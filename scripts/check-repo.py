#!/usr/bin/env python3
"""Validate the RadishChat repository contract and optional PR commit range."""

import argparse
from collections import Counter
from graphlib import CycleError, TopologicalSorter
import json
import os
from pathlib import Path
import re
import subprocess
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
ARCHITECTURE_MAP = "docs/architecture/architecture-map.html"
REQUIRED = (
    "README.md", "AGENTS.md", "CLAUDE.md", "CONTRIBUTING.md", "SECURITY.md",
    "CODE_OF_CONDUCT.md", ".editorconfig", ".gitattributes", ".gitignore",
    ".github/PULL_REQUEST_TEMPLATE.md", ".github/ISSUE_TEMPLATE/config.yml",
    ".github/ISSUE_TEMPLATE/bug-report.yml", ".github/ISSUE_TEMPLATE/change-proposal.yml",
    ".github/rulesets/README.md", ".github/rulesets/master-protection.json",
    ".github/workflows/pr-check.yml", "web/package.json", "docs/README.md", "docs/STANDARDS.md", "docs/status/current.md",
    "docs/planning/project-plan.md", "docs/topics/README.md", ARCHITECTURE_MAP,
    "docs/governance/collaboration.md", "docs/governance/repository.md",
    "docs/adr/0001-product-boundary.md", "docs/adr/0002-branch-pr-rulesets.md",
    "docs/planning/README.md", "docs/records/README.md", "docs/guides/quickstart.md",
    "deploy/README.md", "docs/api/v1.md", ".githooks/commit-msg",
    "scripts/check-repo.py", "scripts/check_api_docs.py", "scripts/test_check_repo.py", "scripts/test_api_docs.py",
)
INLINE_LINK = re.compile(r"!?(?<!\\)\[[^\[\]\n]+\]\(<?([^\s)>]+)>?(?:[ \t]+['\"].*?['\"])?\)")
HTML_ANCHOR = re.compile(r'\bid=["\']([^"\']+)["\']')
COMMIT = re.compile(
    r"(?:feat|fix|docs|refactor|test|chore|ci|build|perf|revert)"
    r"(?:\([a-z0-9._/-]+\))?!?: \S.*"
)
ROUTE = re.compile(r"^## ([A-Z]+-\d+) (.+)$", re.MULTILINE)
TASK = re.compile(r'^\| <a id="([a-z]+-\d+-\d+)"></a> ([A-Z]+-\d+-\d+) ([^|]+) \|')
EXECUTION = {"已完成", "进行中", "待验收", "待开始"}
SKIP = {".git", "node_modules", "dist", "vendor", "third-party", "__pycache__"}
INDEX_FILES = {"AGENTS.md", "CLAUDE.md", "README.md", "CHANGELOG.md", "SKILL.md"}
VALID_FRONTMATTER_MAINTENANCE = frozenset({"frozen", "living", "normative"})
VALID_FRONTMATTER_STATUS = frozenset({"open", "partial", "done", "blocked", "closed"})
FRONTMATTER_STATUS_REQUIRING_NOTE = frozenset({"partial", "blocked"})
VALID_FRONTMATTER_AUTHORITY = frozenset({"reference"})
FRONTMATTER_KEY_LINE = re.compile(r"^([A-Za-z][A-Za-z0-9_-]*):(.*)$")


def tracked_text():
    if not (ROOT / ".git").exists():
        return
    suffixes = {".go", ".mod", ".sum", ".py", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".css", ".html",
                ".json", ".yaml", ".yml", ".sh", ".tsv", ".example", ".acceptance", ".sha256", ".md"}
    for name in git("ls-files", "-z").split("\0"):
        path = ROOT / name
        if (not name or path.is_symlink() or not path.is_file()
                or SKIP.intersection(Path(name).parts)):
            continue
        if path.suffix in suffixes or name.startswith(".githooks/") or name in {"Dockerfile", "LICENSE"}:
            yield path


def owned_markdown():
    yield from ROOT.glob("*.md")
    for area in ("docs", ".github", "deploy", "examples", "testdata"):
        for folder, names, files in os.walk(ROOT / area):
            names[:] = [name for name in names if name not in SKIP]
            for name in files:
                if name.endswith(".md"):
                    yield Path(folder) / name


def read_text(path):
    return path.read_bytes().decode("utf-8")


def outside_code(text):
    fence = None
    for line in text.splitlines():
        marker = re.match(r"^\s{0,3}(`{3,}|~{3,})", line)
        if marker:
            sequence = marker.group(1)
            if fence is None:
                fence = sequence
            elif sequence.startswith(fence):
                fence = None
            continue
        if fence is None:
            yield line


def anchors(text):
    found = set()
    counts = Counter()
    for line in outside_code(text):
        found.update(HTML_ANCHOR.findall(line))
        match = re.match(r"^#{1,6}\s+(.+?)\s*#*$", line)
        if match:
            heading = re.sub(r"[^\w\- ]", "", match[1].lower()).replace(" ", "-")
            found.add(f"{heading}-{counts[heading]}" if counts[heading] else heading)
            counts[heading] += 1
    return found


def local_links(text):
    for line in outside_code(text):
        for link in INLINE_LINK.findall(line):
            parsed = urlsplit(link)
            if not (parsed.scheme or parsed.netloc or parsed.path.startswith("/")):
                yield link


def link_problems(path, text):
    for link in local_links(text):
        problem = local_link_problem(path, link)
        if problem:
            yield f"{path.relative_to(ROOT)}: {problem}"


def navigation_problems(documents):
    edges = {}
    for path, text in documents.items():
        targets = [(path.parent / unquote(urlsplit(link).path)).resolve() for link in local_links(text)]
        edges[path] = [target for target in targets if target in documents]

    pending = [ROOT / "README.md"]
    seen = set()
    while pending:
        path = pending.pop()
        if path not in seen:
            seen.add(path)
            pending.extend(edges.get(path, []))
    for path in sorted(documents.keys() - seen):
        if path.is_relative_to(ROOT / "docs"):
            yield f"{path.relative_to(ROOT)}: not reachable from README.md"
    for folder in ("records", "planning"):
        parent = ROOT / "docs" / folder
        index = parent / "README.md"
        counts = Counter(edges.get(index, []))
        for path in sorted(documents):
            if path.parent == parent and path != index and counts[path] != 1:
                yield f"{path.relative_to(ROOT)}: expected one link in {folder}/README.md"


def parse_doc_frontmatter(text):
    if not text.startswith("---\n"):
        return None
    lines = text.split("\n")
    closing_index = None
    for index in range(1, len(lines)):
        if lines[index] == "---":
            closing_index = index
            break
    if closing_index is None:
        raise ValueError("unterminated frontmatter")
    fields = {}
    for line in lines[1:closing_index]:
        match = FRONTMATTER_KEY_LINE.match(line)
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        if not match:
            raise ValueError(f"expected flat frontmatter, got {line!r}")
        key = match.group(1)
        if key in fields:
            raise ValueError(f"duplicate frontmatter field {key}")
        if key not in {"maintenance", "status", "statusNote", "authority"}:
            raise ValueError(f"unknown frontmatter field {key}")
        raw_value = match.group(2).strip()
        is_quoted = len(raw_value) >= 2 and (
            (raw_value[0] == '"' and raw_value[-1] == '"')
            or (raw_value[0] == "'" and raw_value[-1] == "'")
        )
        if raw_value.startswith(('"', "'")) and not is_quoted:
            raise ValueError(f"unclosed frontmatter quote in {key}")
        if is_quoted:
            value = raw_value[1:-1].strip()
        elif raw_value == "~" or raw_value.lower() == "null":
            value = ""
        else:
            value = raw_value
        fields[key] = value
    return fields


def legacy_records():
    # Only records predating the metadata standard can omit the header.
    if not (ROOT / ".git").exists():
        return None
    baseline = git("log", "-1", "--diff-filter=A", "--format=%H", "--", "docs/STANDARDS.md").strip()
    if not baseline:
        return set()
    return set(git("ls-tree", "-r", "--name-only", baseline, "--", "docs/records").splitlines())


def frontmatter_problems(documents, legacy):
    for path, text in sorted(documents.items()):
        if not path.is_relative_to(ROOT / "docs"):
            continue
        rendered = path.relative_to(ROOT).as_posix()
        try:
            fields = parse_doc_frontmatter(text)
        except ValueError as error:
            yield f"{rendered}: {error}"
            continue
        if fields is None:
            if path.name in INDEX_FILES:
                continue
            if path.parent == ROOT / "docs/records" and (legacy is None or rendered in legacy):
                continue
            yield f"{rendered}: missing frontmatter maintenance"
            continue
        if fields.get("maintenance") not in VALID_FRONTMATTER_MAINTENANCE:
            yield f"{rendered}: invalid frontmatter maintenance {fields.get('maintenance')!r}"
        if path.parent == ROOT / "docs/planning" and not fields.get("status"):
            yield f"{rendered}: plan requires frontmatter status"
        if "status" in fields:
            status = fields["status"]
            if status not in VALID_FRONTMATTER_STATUS:
                yield f"{rendered}: invalid frontmatter status {status!r}"
            elif status in FRONTMATTER_STATUS_REQUIRING_NOTE and not fields.get("statusNote"):
                yield f"{rendered}: frontmatter status {status!r} requires a non-empty statusNote"
        if "statusNote" in fields:
            if "status" not in fields:
                yield f"{rendered}: frontmatter statusNote requires status"
            if not fields["statusNote"]:
                yield f"{rendered}: frontmatter statusNote must be non-empty"
        if "authority" in fields and fields["authority"] not in VALID_FRONTMATTER_AUTHORITY:
            yield f"{rendered}: invalid frontmatter authority {fields['authority']!r}"


def local_link_problem(path, link):
    parsed = urlsplit(link)
    target = (path.parent / unquote(parsed.path)).resolve() if parsed.path else path
    if not target.is_relative_to(ROOT) or not target.exists():
        return f"unresolved link {link}"
    if parsed.fragment and target.suffix == ".md" and unquote(parsed.fragment) not in anchors(read_text(target)):
        return f"unresolved anchor {link}"


def architecture_problems(expected):
    path = ROOT / ARCHITECTURE_MAP
    html = read_text(path)
    match = re.search(r'<script type="application/json" id="map-data">(.*?)</script>', html, re.DOTALL)
    if not match:
        yield f"{ARCHITECTURE_MAP}: missing map-data"
        return
    nodes = json.loads(match[1])
    by_id = {node["id"]: node for node in nodes}
    roots = [node["id"] for node in nodes if node["parent"] is None]
    if len(by_id) != len(nodes) or len(roots) != 1:
        yield f"{ARCHITECTURE_MAP}: expected unique node IDs and one root"
        return
    for missing in sorted(expected.keys() - by_id.keys()):
        yield f"{ARCHITECTURE_MAP}: missing topic or implementation task {missing}"
    for key in sorted(by_id.keys() - expected.keys()):
        if re.fullmatch(r"[a-z]+-\d+(?:-\d+)?|p\d+", key) or by_id[key]["parent"] == "capabilities":
            yield f"{ARCHITECTURE_MAP}: no matching plan or topic for {key}"
    try:
        TopologicalSorter({key: node["upstream"] for key, node in by_id.items()}).prepare()
    except CycleError as error:
        yield f"{ARCHITECTURE_MAP}: upstream cycle {error.args[1]}"
    for key, node in by_id.items():
        context = f"{ARCHITECTURE_MAP} [{key}]"
        if not all(isinstance(node[field], str) and node[field].strip() for field in ("id", "title", "stage", "note")):
            yield f"{context}: missing node description or stage"
        if node["status"] not in EXECUTION:
            yield f"{context}: unknown execution status"
        seen = set()
        ancestor = key
        while ancestor != roots[0]:
            if ancestor not in by_id or ancestor in seen:
                yield f"{context}: broken parent chain at {ancestor}"
                break
            seen.add(ancestor)
            ancestor = by_id[ancestor]["parent"]
        for field in ("upstream", "focus"):
            refs = node[field] if field == "upstream" else node.get(field, [])
            if (not isinstance(refs, list) or key in refs or len(set(refs)) != len(refs)
                    or set(refs) - by_id.keys()):
                yield f"{context}: invalid {field} references {refs}"
        links = set()
        if not node["sources"]:
            yield f"{context}: missing supporting source"
        for label, href in node["sources"]:
            parsed = urlsplit(href)
            if not label.strip() or not parsed.path or parsed.scheme or parsed.netloc or parsed.path.startswith("/"):
                yield f"{context}: expected a labeled repository-relative source, got {href}"
                continue
            problem = local_link_problem(path, href)
            if problem:
                yield f"{context}: {problem}"
            links.add(href)
        if key in expected:
            owner = expected[key]
            if owner["source"] not in links:
                yield f"{context}: missing owner link {owner['source']}"
            for field in ("parent", "title", "stage", "status"):
                if field in owner and node[field] != owner[field]:
                    yield f"{context}: expected {field} {owner[field]!r}, got {node[field]!r}"


def topic_problems():
    topics = ROOT / "docs/topics"
    index = read_text(topics / "README.md")
    rows = re.findall(r"^\| \[([^\]]+)\]\(([^)#]+\.md)\) \| (.+) \|$", index, re.MULTILINE)
    groups = {file: (label, links) for label, file, links in rows}
    files = sorted(p for p in topics.glob("*.md") if p.name != "README.md")
    if len(groups) != len(rows) or set(groups) != {p.name for p in files}:
        yield "topic index must have one group row per topic file"
    expected = {}
    for path in files:
        label, links = groups.get(path.name, ("", ""))
        content = "\n".join(outside_code(read_text(path)))
        title = re.search(r"^# (.+)$", content, re.MULTILINE)
        if not title or title[1] != label:
            yield f"{path.name}: expected one matching group title in the topic index"
            continue
        expected[path.stem] = dict(parent="capabilities", title=title[1], source=f"../topics/{path.name}")
        sections = list(ROUTE.finditer(content))
        if not sections:
            yield f"{path.name}: no subtopics"
        for i, match in enumerate(sections):
            item, name = match.groups()
            key = item.lower()
            if key in expected:
                yield f"{item} has multiple owners: {expected[key]['source']} and {path.name}"
            href = f"{path.name}#{key}"
            if links.count(f"[{item} {name}]({href})") != 1 or index.count(f"]({href})") != 1:
                yield f"{item}: expected one matching owner link and title in the topic index"
            stop = sections[i + 1].start() if i + 1 < len(sections) else len(content)
            section = content[match.end():stop]
            state = re.match(r"\s*\*\*([^*\n]+) · ([^*\n]+)\*\*", section)
            if not state or state[2] not in EXECUTION:
                yield f"{href}: missing or invalid stage and status"
                continue
            expected[key] = dict(parent=path.stem, title=name, stage=state[1], status=state[2],
                                 source=f"../topics/{href}")
            for line in section.splitlines():
                if not re.match(r"^\|\s*(?:<a |[A-Z]+-\d+-\d+ )", line):
                    continue
                row = TASK.match(line)
                if not row or not line.endswith("|"):
                    yield f"{href}: malformed task row {line[:70]}"
                    continue
                task, label, summary = row.groups()
                if task in expected or task != label.lower() or task.rsplit("-", 1)[0] != key:
                    yield f"{href}: duplicate or misplaced task {label}"
                result = line.split("|")[-2].strip()
                status = result.partition("。")[0]
                if status not in EXECUTION:
                    yield f"{href}: invalid task status for {label}"
                if status == "已完成" and not INLINE_LINK.search(result):
                    yield f"{href}: completed task {label} needs evidence"
                expected[task] = dict(parent=key, title=summary, status=status,
                                      source=f"../topics/{path.name}#{task}")

    plan = read_text(ROOT / "docs/planning/project-plan.md")
    for stage, status in re.findall(r"^\| (P\d+) \*\*([^*|\n]+)\*\*", plan, re.MULTILINE):
        if stage.lower() in expected or status not in EXECUTION:
            yield f"{stage}: duplicate milestone or invalid execution status"
        expected[stage.lower()] = dict(parent="milestones", stage=stage, status=status,
                                       source="../planning/project-plan.md#milestones")
    yield from architecture_problems(expected)


def workflow_problems(workflow):
    header, _, jobs = workflow.partition("\njobs:\n")
    if not re.search(r"(?m)^  pull_request:\n    branches:\n      - dev\n      - master$", header):
        yield "PR Checks must target dev and master."
    if re.search(r"(?m)^  (push|pull_request_target):", header):
        yield "PR Checks must run only in its declared pull request context."
    if not re.search(r"(?m)^permissions:\n  contents: read$", header):
        yield "PR Checks must declare read-only content permissions."

    job_blocks = re.split(r"(?m)^  ([a-z][a-z0-9-]*):\n", jobs)[1:]
    jobs_by_id = dict(zip(job_blocks[::2], job_blocks[1::2]))
    gate_results = {"repo-hygiene": "HYGIENE", "go-checks": "GO_CHECKS", "web-checks": "WEB_CHECKS"}
    dependencies = ", ".join(gate_results)
    success_tests = " && ".join(f'test "${variable}" = success' for variable in gate_results.values())
    candidate = jobs_by_id.get("candidate-quality", "")
    gate_lines = {
        "    name: Candidate Quality",
        f"    needs: [{dependencies}]",
        "    if: ${{ always() }}",
        "        if: ${{ always() }}",
        f"        run: {success_tests}",
        *(f"          {variable}: ${{{{ needs.{job}.result }}}}" for job, variable in gate_results.items()),
    }
    masks_failure = re.compile(r"(?m)^ +(?:- )?continue-on-error:(?! false$)")
    if not gate_lines.issubset(candidate.splitlines()) or masks_failure.search(candidate):
        yield "Candidate Quality must always run and require success from Repo Hygiene, Go Checks, and Web Checks."

    required_commands = {
        "repo-hygiene": (
            "python3 -B -m unittest discover -s scripts",
            'python3 scripts/check-repo.py --base "$PR_BASE" --head "$PR_HEAD"',
        ),
        "go-checks": ("go test -mod=readonly -count=1 -race ./...", "go vet -mod=readonly ./..."),
        "web-checks": ("npm ci --no-audit --no-fund", "npm run build"),
    }
    for job, commands in required_commands.items():
        body = jobs_by_id.get(job, "")
        if (
            not {f"        run: {command}" for command in commands}.issubset(body.splitlines())
            or re.search(r"(?m)^ +(?:- )?if:", body)
            or masks_failure.search(body)
        ):
            yield f"PR Checks job {job} must run its required commands and report failures."


def governance_problems():
    ruleset = json.loads(read_text(ROOT / ".github/rulesets/master-protection.json"))
    rules = {rule["type"]: rule.get("parameters", {}) for rule in ruleset["rules"]}
    pr = rules.get("pull_request", {})
    required = rules.get("required_status_checks", {})
    if (
        ruleset["target"] != "branch" or ruleset["enforcement"] != "active"
        or ruleset["bypass_actors"] != []
        or ruleset["conditions"]["ref_name"] != {"include": ["refs/heads/master"], "exclude": []}
        or not {"deletion", "non_fast_forward"}.issubset(rules)
        or pr.get("allowed_merge_methods") != ["merge", "rebase"]
        or pr.get("required_approving_review_count") != 0
        or pr.get("required_review_thread_resolution") is not True
        or required.get("required_status_checks") != [{"context": "Candidate Quality"}]
        or required.get("strict_required_status_checks_policy") is not True
    ):
        yield "Ruleset differs from the documented master branch contract."

    yield from workflow_problems(read_text(ROOT / ".github/workflows/pr-check.yml"))

    web_package = json.loads(read_text(ROOT / "web/package.json"))
    if web_package.get("scripts", {}).get("build") != "tsc --noEmit && vite build":
        yield "The Web build must type-check with TypeScript before running the Vite production build."

    agents = read_text(ROOT / "AGENTS.md")
    if len(agents.splitlines()) > 300 or len(agents.encode("utf-8")) > 20 * 1024:
        yield "AGENTS.md exceeds 300 lines or 20 KiB."
    if read_text(ROOT / "CLAUDE.md") != "# Claude Code Entry\n\nSee @AGENTS.md\n":
        yield "CLAUDE.md must match the standard 3-line pointer to AGENTS.md."

    command = 'exec python3 -B scripts/check-repo.py --commit-msg "$msg_file"'
    if command not in read_text(ROOT / ".githooks/commit-msg").splitlines():
        yield "commit-msg must use the repository commit validator."
    yield from topic_problems()


def git(*args):
    return subprocess.run(
        ["git", "-C", str(ROOT), *args], check=True, text=True, capture_output=True,
    ).stdout


def message_problems(subject, body, merge=False):
    if not subject.strip():
        yield "提交标题不能为空。"
    elif not (merge and subject.startswith("Merge ")) and not COMMIT.fullmatch(subject):
        yield f"提交标题须符合 Conventional Commits，例如 docs(plan): 更新验收范围。收到 {subject!r}"
    if re.search(r"^[ \t]*Co-Authored-By:.*(?:Claude|Anthropic|OpenAI|Codex|ChatGPT|Gemini|Google AI|"
                 r"Copilot|Cursor|Devin|Antigravity|Windsurf|Cline|Aider)", body, re.I | re.M):
        yield "禁止在提交信息中加入 AI 协作者署名。"
    if re.search(r"Generated with.*(?:Claude|Codex|ChatGPT|Gemini|Copilot|Cursor|AI)|🤖", body, re.I):
        yield "禁止在提交信息中加入 AI 生成署名标记。"


def check_message_file(path):
    try:
        lines = [line for line in read_text(path).splitlines() if not line.startswith("#")]
        subject = next((line for line in lines if line.strip()), "")
        merge = subject.startswith("Merge ") and (
            ROOT / git("rev-parse", "--git-path", "MERGE_HEAD").strip()
        ).is_file()
        problems = list(message_problems(subject, "\n".join(lines), merge))
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        problems = [str(error)]
    for issue in problems:
        print(f"[commit-msg] {issue}")
    return int(bool(problems))


def git_problems(base, head):
    for ref in (base, head):
        if not re.fullmatch(r"[0-9a-fA-F]{7,64}", ref):
            raise ValueError("PR base and head must be commit SHAs.")
    point = git("merge-base", base, head).strip()
    git("diff", "--check", point, head)
    commits = git("log", "-z", "--no-merges", "--format=%h%x00%s%x00%B", f"{point}..{head}")
    fields = commits.removesuffix("\0").split("\0") if commits else []
    if len(fields) % 3:
        raise ValueError("Incomplete commit metadata.")
    for offset in range(0, len(fields), 3):
        sha, subject, body = fields[offset:offset + 3]
        for issue in message_problems(subject, body):
            yield f"{sha}: {issue}"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base")
    parser.add_argument("--head")
    parser.add_argument("--commit-msg", type=Path)
    args = parser.parse_args()
    if (args.base is None) != (args.head is None):
        parser.error("--base and --head must be provided together")

    if args.commit_msg is not None:
        if args.base:
            parser.error("--commit-msg cannot be combined with a PR range")
        return check_message_file(args.commit_msg)

    from check_api_docs import api_problems

    problems = []
    documents = {}
    paths = set(owned_markdown())
    for name in REQUIRED:
        path = ROOT / name
        if path.is_file():
            paths.add(path)
        else:
            problems.append(f"Missing required file: {name}")

    try:
        paths.update(tracked_text())
        for path in sorted(paths):
            content = read_text(path)
            if content.startswith("\ufeff") or "\r" in content or not content.endswith("\n"):
                problems.append(f"{path.relative_to(ROOT)}: expected UTF-8, LF and final newline")
            if path.suffix == ".md":
                documents[path] = content
                problems.extend(link_problems(path, content))
        problems.extend(api_problems(ROOT))
        problems.extend(navigation_problems(documents))
        problems.extend(frontmatter_problems(documents, legacy_records()))
        if not problems:
            problems.extend(governance_problems())
        if args.base:
            problems.extend(git_problems(args.base, args.head))
    except subprocess.CalledProcessError as exc:
        problems.append((exc.stdout or exc.stderr or str(exc)).strip())
    except (OSError, ValueError, KeyError, TypeError) as exc:
        problems.append(str(exc))

    for issue in problems:
        print(issue)
    if problems:
        return 1
    print("RadishChat repository checks passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

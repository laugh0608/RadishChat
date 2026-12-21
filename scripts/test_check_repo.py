"""Exercise governance rules without modifying the checkout or its Git index."""

import importlib.util
import json
import re
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location("repo", Path(__file__).with_name("check-repo.py"))
repo = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(repo)
ROOT = repo.ROOT


class DocumentChecks(unittest.TestCase):
    def test_frontmatter(self):
        path = ROOT / "docs/planning/example.md"

        def errors(header):
            return list(repo.frontmatter_problems({path: "---\n" + header + "\n---\n"}, set()))

        self.assertEqual([], errors("maintenance: living\nstatus: blocked\nstatusNote: waiting"))
        for bad in ("", "maintenance: unknown", "status: open", "maintenance: living\nstatus: unknown",
                    "maintenance: living\nstatus: blocked", "maintenance: living\nstatus: partial\nstatusNote: ''",
                    "maintenance: living\nstatus: done\nstatus: open", "maintenance: living\nstatus: 'open",
                    "maintenance: living\nstatus: done\nauthority: invalid", "maintenance: frozen\nname: bad"):
            with self.subTest(header=bad):
                self.assertTrue(errors(bad))
        self.assertTrue(list(repo.frontmatter_problems({path: "---\nmaintenance: living\n"}, set())))

    def test_only_legacy_records_may_omit_metadata(self):
        old = "docs/records/old.md"
        docs = {ROOT / old: "# Old", ROOT / "docs/records/new.md": "# New", ROOT / "docs/README.md": "# Index"}
        issues = list(repo.frontmatter_problems(docs, {old}))
        self.assertEqual(len(issues), 1)
        self.assertIn("new.md", issues[0])
        docs[ROOT / old] = "---\nstatus: done\n---\n"
        self.assertEqual(len(list(repo.frontmatter_problems(docs, {old}))), 2)

    def test_links_and_navigation(self):
        root, index, record = [ROOT / p for p in ("README.md", "docs/records/README.md", "docs/records/a.md")]
        docs = {root: "[Index](docs/records/README.md)", index: "[A](a.md#intro)", record: "# Intro"}
        self.assertEqual([], list(repo.navigation_problems(docs)))
        docs[index] += " [Again](a.md)"
        self.assertIn("expected one link", "\n".join(repo.navigation_problems(docs)))
        docs[root] = "~~~\n[Index](docs/records/README.md)\n~~~"
        self.assertIn("not reachable", "\n".join(repo.navigation_problems(docs)))
        self.assertIn("unresolved anchor", next(repo.link_problems(root, "[Gone](#missing)")))
        self.assertIn("unresolved link", next(repo.link_problems(record, "[Gone](missing.md)")))

    def test_workflow_must_run_tests(self):
        workflow = repo.read_text(ROOT / ".github/workflows/pr-check.yml")
        self.assertEqual([], list(repo.workflow_problems(workflow)))
        self.assertTrue(list(repo.workflow_problems(workflow.replace("unittest discover", "unittest skip"))))


class MapChecks(unittest.TestCase):
    def test_checkout(self):
        self.assertEqual([], list(repo.topic_problems()))

    def changed(self, path, transform):
        original = repo.read_text
        data = original(ROOT / path)
        changed = transform(data)
        self.assertNotEqual(data, changed)
        with patch.object(repo, "read_text", lambda file: changed if file == ROOT / path else original(file)):
            return "\n".join(repo.topic_problems())

    def test_graph_drift(self):
        for field, value, issue in (
            ("title", "Rename", "expected title"), ("stage", "PX", "expected stage"),
            ("status", "unknown", "unknown execution status"), ("parent", "runtime", "expected parent"),
            ("upstream", ["ops-01"], "upstream cycle"),
        ):
            def alter(html):
                start = html.index('id="map-data">') + len('id="map-data">')
                end = html.index("</script>", start)
                nodes = json.loads(html[start:end])
                target = next(n for n in nodes if n["id"] == "ops-01")
                target[field] = value
                return html[:start] + json.dumps(nodes) + html[end:]

            with self.subTest(field=field):
                self.assertIn(issue, self.changed(repo.ARCHITECTURE_MAP, alter))

    def test_progress_drift(self):
        def toggle(match):
            status = "待开始" if match[2] == "已完成" else "已完成"
            return match[1] + status

        plan = "docs/planning/project-plan.md"
        issue = self.changed(plan, lambda text: re.sub(r"(?m)^(\| P\d+ \*\*)(\w+)", toggle, text, count=1))
        self.assertIn("expected status", issue)
        topic = "docs/topics/deployment.md"
        issue = self.changed(topic, lambda text: re.sub(r'(?m)^(\| <a id=".*\| )(\w+)(?=。)', toggle, text, count=1))
        self.assertIn("expected status", issue)
        issue = self.changed(topic, lambda text: text.replace('id="ops-01-05"', 'id="ops-01-04"'))
        self.assertIn("duplicate or misplaced", issue)
        issue = self.changed(topic, lambda text: re.sub(r'(?m)^(\| <a id=".*\| 已完成)。.*$', r"\1。 |", text, count=1))
        self.assertIn("needs evidence", issue)


class CommitChecks(unittest.TestCase):
    def test_titles_and_attribution(self):
        subject = "docs(api-v1)!: 更新字段"
        self.assertEqual([], list(repo.message_problems(subject, "")))
        self.assertEqual([], list(repo.message_problems("Merge branch 'test'", "", merge=True)))
        for bad in ("", "Merge fake", "Revert fake", "style: bad", "docs(API): bad", "fix:  bad"):
            with self.subTest(subject=bad):
                self.assertTrue(list(repo.message_problems(bad, "")))
        for body in ("Co-Authored-By: Codex", "generated with AI", "🤖"):
            self.assertTrue(list(repo.message_problems(subject, body)))

    def test_message_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "COMMIT_EDITMSG"
            path.write_text("# comment\n\ndocs: 校验\n", encoding="utf-8")
            self.assertEqual(0, repo.check_message_file(path))

    def test_range_checks_every_commit(self):
        log = "abc1234\0docs: ok\0docs: ok\0def4567\0bad\0bad\0"
        with patch.object(repo, "git", side_effect=["aaaaaaa", "", log]):
            issues = list(repo.git_problems("aaaaaaa", "bbbbbbb"))
            self.assertEqual(len(issues), 1)
            self.assertIn("def4567", issues[0])

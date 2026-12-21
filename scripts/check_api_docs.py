"""Static checks for the current ServeMux syntax and selected v1 wire shapes."""

import re
from pathlib import Path

DOC = "docs/api/v1.md"
NON_API = {"/api/", "GET /assets/", "GET /{$}", "GET /encrypted"}
# Skip comments and quoted text (including raw SQL). Collect literal constants
# before resolving registrations, since botReplyRoute lives in a different file.
GO_TOKEN = re.compile(
    r"""//[^\n]*|/\*.*?\*/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`|"""
    r'\bconst\s+(\w+)\s*=\s*"([^"\\]*)"[ \t]*(?=$|//)|'
    r'\.\s*Handle(?:Func)?\b|(?P<unknown>\bmux\s*\.\s*(?!(?:HandleFunc|Handle|Handler|ServeHTTP)\b)\w+)',
    re.S | re.M,
)


def add(routes, key, location, errors):
    if key in routes:
        errors.append(f"{location}: duplicate {key} (first at {routes[key]})")
    else:
        routes[key] = location


def go_routes(sources, errors):
    constants, calls, routes = {}, [], {}
    for path, code in sources.items():
        for token in GO_TOKEN.finditer(code):
            if token["unknown"]:
                errors.append(f"{path}: unsupported ServeMux selector {token[0]}")
            elif token[1]:
                constants.setdefault(token[1], []).append(token[2])
            elif token[0].startswith("."):
                location = f"{path}:{code.count(chr(10), 0, token.start()) + 1}"
                call = re.match(r'\s*\(\s*([^,]+),', code[token.end():])
                calls.append((location, call[1] if call else ""))
    for location, arg in calls:
        pattern = ""
        for part in re.split(r'\s*\+\s*', arg.strip()):
            literal = re.fullmatch(r'"([^"\\]*)"', part)
            if literal:
                pattern += literal[1]
            elif len(constants.get(part, [])) == 1:
                pattern += constants[part][0]
            else:
                errors.append(f"{location}: unsupported ServeMux registration {arg!r}")
                break
        else:
            if pattern in NON_API:
                continue
            if not re.fullmatch(r'[A-Z]+ /(?:api/v1/\S+|healthz)', pattern):
                errors.append(f"{location}: unsupported ServeMux pattern {pattern!r}")
            else:
                add(routes, pattern, location, errors)
    return routes


# Check inline code in the endpoint's own row, independently of surrounding prose.
DOC_SHAPES = {
    "GET /rooms/{room}/messages": ("id:int64", "{messages,more}"),
    "POST /rooms/{room}/messages": ("{markdown,requestId}",),
    "POST /encryption/rooms/{room}/messages": ("{epoch,requestId,senderVersion,peerVersion,ciphertext,envelopes}",),
    "GET /encryption/rooms/{room}/messages": ("epoch", "id:string", "{messages,more,serverTime}"),
    "PUT /encryption/backups/{version}/keys": ("?epoch={epoch}", "{rooms}"),
    "GET /encryption/backups/{version}/rooms/{room}/messages": ("{messages,more}",),
}


def shape(token):
    token = token.replace(" ", "")
    if token.startswith("{") and token.endswith("}"):
        return tuple(sorted(token[1:-1].split(",")))
    return token


def doc_routes(doc, errors):
    routes, fence = {}, None
    for number, line in enumerate(doc.splitlines(), 1):
        if line.startswith(("```", "~~~")):
            if not fence or line.startswith(fence):
                fence = None if fence else line[:3]
        if fence or not re.match(r'^\|\s*`?[A-Za-z]+\s+/', line):
            continue
        location = f"{DOC}:{number}"
        first, _, detail = line[1:].partition("|")
        for entry in first.replace("`", "").split("·"):
            route = re.sub(r'（[^）]*）$', '', entry.strip())
            method, _, path = route.partition(" ")
            if not re.fullmatch(r'[A-Z]+ /\S+', route):
                errors.append(f"{location}: invalid route {route!r}")
                continue
            key = route if path == "/healthz" else f"{method} /api/v1{path}"
            add(routes, key, location, errors)
            tokens = {shape(part) for part in re.findall(r'`([^`]+)`', detail)}
            for expected in DOC_SHAPES.get(route, ()):
                if shape(expected) not in tokens:
                    errors.append(f"{location}: {route} expected `{expected}`")
    return routes


# gofmt declarations end at a left-aligned closing brace. Check only these
# declarations, not e.g. another struct's identically named JSON field.
GO_SHAPES = {
    "message": (r'\bID\s+int64\s+`json:"id"`',),
    "encryptionMessage": (r'\bID\s+string\s+`json:"id"`',),
    "sendMessage": (r'\bRequestID\s+string\s+`json:"requestId"`',),
    "encryptionSendInput": (r'\bRequestID\s+string\s+`json:"requestId"`', r'\bEpoch\s+string\s+`json:"epoch"`'),
    "encryptionHistoryPage": (r'\bServerTime\s+int64\s+`json:"serverTime,omitempty"`',),
    "listEncryptedMessages": (r'\.URL\.Query\(\)\.Get\("epoch"\)',),
    "uploadEncryptionBackup": (r'\.URL\.Query\(\)\.Get\("epoch"\)', r'`json:"rooms"`'),
}


def api_problems(root):
    root = Path(root)
    sources = {p.relative_to(root): p.read_text(encoding="utf-8")
               for p in sorted((root / "internal/chat").glob("*.go")) if not p.name.endswith("_test.go")}
    yield from compare_api(sources, (root / DOC).read_text(encoding="utf-8"))


def compare_api(sources, markdown):
    errors = []
    go = go_routes(sources, errors)
    doc = doc_routes(markdown, errors)
    yield from errors
    for key in sorted(go.keys() - doc.keys()):
        yield f"{go[key]}: undocumented route {key} in {DOC}"
    for key in sorted(doc.keys() - go.keys()):
        yield f"{doc[key]}: unregistered route {key}"

    code = GO_TOKEN.sub(lambda m: "" if m[0].startswith("/") else m[0], "\n".join(sources.values()))
    for name, patterns in GO_SHAPES.items():
        block = re.search(r'^(?:type |func \([^)]+\) )' + name + r'\b.*?^}', code, re.M | re.S)
        for pattern in patterns:
            if not block or not re.search(pattern, block[0]):
                yield f"internal/chat: {name} no longer matches {pattern}, review {DOC}"

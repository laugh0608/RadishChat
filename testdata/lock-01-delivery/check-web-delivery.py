#!/usr/bin/env python3
"""Compare the unauthenticated HTTPS delivery with one RadishChat image's Web files."""

import argparse
import gzip
import hashlib
import http.client
import io
import ipaddress
import json
import re
import socket
import ssl
from pathlib import Path
from urllib.parse import urlsplit


MAX_BODY_BYTES = 32 * 1024 * 1024
MANIFEST_LINE = re.compile(r"([0-9a-f]{64})  (index\.html|assets/[A-Za-z0-9_.-]+\.(?:js|css|wasm|txt))")
ORDINARY_CSP = {
    "default-src": {"'none'"}, "script-src": {"'self'"}, "style-src": {"'self'"}, "img-src": {"'self'"},
    "connect-src": {"'self'"}, "font-src": {"'self'"}, "base-uri": {"'none'"}, "frame-ancestors": {"'none'"},
    "form-action": {"'self'"},
}
ASSET_MIME = {
    ".wasm": {"application/wasm"}, ".js": {"text/javascript", "application/javascript"}, ".css": {"text/css"},
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_manifest(path):
    manifest = {}
    for line in path.read_text(encoding="ascii").splitlines():
        match = MANIFEST_LINE.fullmatch(line)
        require(match, f"Invalid asset manifest row: {line!r}")
        digest, name = match.groups()
        require(name not in manifest, f"Duplicate asset in manifest: {name}")
        manifest[name] = digest
    wasm_names = [name for name in manifest if name.endswith(".wasm")]
    require(
        "index.html" in manifest and any(name.endswith(".js") for name in manifest) and len(wasm_names) == 1,
        "Expected index.html, JavaScript and exactly one WASM asset in the image manifest",
    )
    return manifest, wasm_names[0]


def read_https(host, port, tls, connect_address, path, encoding):
    connection = http.client.HTTPSConnection(host, port, context=tls, timeout=15)
    try:
        if connect_address:
            with socket.create_connection((connect_address, port), timeout=15) as tcp:
                connection.sock = tls.wrap_socket(tcp, server_hostname=host)
        connection.request("GET", path, headers={"Accept-Encoding": encoding})
        with connection.getresponse() as response:
            body = response.read(MAX_BODY_BYTES + 1)
            require(len(body) <= MAX_BODY_BYTES, f"{path}: response too large")
            return response.status, response.headers, body
    finally:
        connection.close()


def cache_directives(headers):
    return {item.strip().lower() for field in headers.get_all("Cache-Control", []) for item in field.split(",")}


def parse_policy(headers, path):
    policies = headers.get_all("Content-Security-Policy", [])
    require(len(policies) == 1 and "," not in policies[0], f"{path}: expected one enforced CSP")
    directives = {}
    for raw in policies[0].split(";"):
        fields = raw.split()
        if fields:
            name, *values = fields
            require(name not in directives, f"{path}: duplicate CSP directive {name}")
            directives[name] = set(values)
    return directives


def check_html(headers, body, digest, path):
    require(headers.get_content_type() == "text/html", f"{path}: expected HTML")
    require("no-cache" in cache_directives(headers), f"{path}: expected HTML revalidation")
    require(hashlib.sha256(body).hexdigest() == digest, f"{path}: differs from image index.html")
    return parse_policy(headers, path)


def verify(args):
    origin = urlsplit(args.origin)
    require(
        origin.scheme == "https" and origin.hostname
        and args.origin.rstrip("/") == f"https://{origin.netloc}" and not origin.username and origin.password is None
        and "@" not in origin.netloc,
        "Use an HTTPS origin without credentials, a path, query or fragment",
    )
    port = origin.port if origin.port is not None else 443
    tls = ssl.create_default_context(cafile=args.ca_file)
    manifest, wasm_name = read_manifest(args.manifest)

    def get(path, status=200, encoding="identity"):
        actual, headers, body = read_https(origin.hostname, port, tls, args.connect_address, path, encoding)
        require(actual == status, f"{path}: HTTP {actual}, expected {status}")
        if encoding == "identity":
            require(headers.get("Content-Encoding", "identity").lower() == "identity", f"{path}: unexpected encoding")
        return headers, body

    root_headers, root_body = get("/")
    normal_policy = check_html(root_headers, root_body, manifest["index.html"], "/")
    require(normal_policy == ORDINARY_CSP, "/: CSP differs from the candidate's ordinary-page policy")
    info_headers, info_body = get("/api/v1/info")
    require(info_headers.get_content_type() == "application/json", "/api/v1/info: expected JSON")
    info = json.loads(info_body)
    require(isinstance(info, dict) and info.get("endToEndEncryption") is False, "/api/v1/info: release flag must be false")
    require(info.get("encryptedChatPreview") is (not args.disabled), "/api/v1/info: unexpected preview flag")

    if args.disabled:
        get("/encrypted", status=404)
        get("/api/v1/encryption/device", status=404)
        return {"result": "LOCK01_WEB_ROLLBACK_PASSED", "origin": args.origin}

    page_headers, page_body = get("/encrypted")
    encrypted_policy = check_html(page_headers, page_body, manifest["index.html"], "/encrypted")
    require(
        encrypted_policy == {**normal_policy, "script-src": {"'self'", "'wasm-unsafe-eval'"}},
        "/encrypted: CSP differs by more than the WASM permission",
    )
    wasm_size = 0
    for name, digest in manifest.items():
        if name == "index.html":
            continue
        headers, body = get("/" + name)
        require(hashlib.sha256(body).hexdigest() == digest, f"/{name}: differs from image asset")
        suffix = Path(name).suffix
        if suffix in ASSET_MIME:
            require(headers.get_content_type() in ASSET_MIME[suffix], f"/{name}: unexpected Content-Type")
            cache = cache_directives(headers)
            has_max_age = any(re.fullmatch(r"max-age=[1-9][0-9]*", item) for item in cache)
            require({"public", "immutable"} <= cache and has_max_age and not {"no-store", "no-cache", "private"} & cache,
                    f"/{name}: expected cacheable, immutable content")
        if name == wasm_name:
            require(body.startswith(b"\x00asm"), f"/{name}: invalid WASM")
            wasm_size = len(body)

    headers, body = get("/" + wasm_name, encoding="gzip")
    require(headers.get_content_type() == "application/wasm", f"/{wasm_name}: unexpected negotiated MIME")
    encoding = headers.get("Content-Encoding", "identity").lower()
    require(encoding in {"gzip", "identity"}, f"/{wasm_name}: unexpected Content-Encoding {encoding}")
    require(not args.require_gzip or encoding == "gzip", f"/{wasm_name}: proxy did not serve gzip")
    if encoding == "gzip":
        vary = {item.strip().lower() for item in headers.get("Vary", "").split(",")}
        require("accept-encoding" in vary, f"/{wasm_name}: missing Vary: Accept-Encoding")
        with gzip.GzipFile(fileobj=io.BytesIO(body)) as compressed:
            decoded = compressed.read(wasm_size + 1)
    else:
        decoded = body
    require(hashlib.sha256(decoded).hexdigest() == manifest[wasm_name], f"/{wasm_name}: negotiated body differs from image")
    return {
        "result": "LOCK01_WEB_DELIVERY_PASSED",
        "origin": args.origin,
        "files": len(manifest),
        "wasm": {"path": "/" + wasm_name, "sha256": manifest[wasm_name], "bytes": wasm_size,
                 "encoding": encoding, "encoded_bytes": len(body)},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin", help="HTTPS origin of the authorized acceptance instance")
    parser.add_argument("manifest", type=Path, help="sha256sum output from /app/web in the candidate image")
    parser.add_argument("--ca-file", help="PEM trust roots for test CA; TLS verification stays enabled")
    parser.add_argument("--connect-address", type=ipaddress.ip_address, help="IP override for a local fixture; keep hostname and SNI")
    parser.add_argument("--require-gzip", action="store_true", help="require the proxy to serve gzip for the WASM resource")
    parser.add_argument("--disabled", action="store_true", help="check the candidate flags and routes after rollback")
    args = parser.parse_args()
    if args.connect_address:
        args.connect_address = str(args.connect_address)
    try:
        print(json.dumps(verify(args)))
    except (ValueError, OSError, EOFError, http.client.HTTPException) as error:
        parser.exit(1, f"LOCK01 Web delivery check failed: {error}\n")


if __name__ == "__main__":
    main()

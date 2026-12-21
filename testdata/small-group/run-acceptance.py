"""Run the P2 keyboard/mouse rehearsal on an isolated loopback HTTPS instance."""

import argparse
import base64
from contextlib import ExitStack
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import ssl
import subprocess
import tempfile
import time

HERE = Path(__file__).resolve().parent
HOST = "chat-a.radishchat.test"


def run(*args, cwd=None, env=None, data=None):
    return subprocess.run(args, cwd=cwd, env=env, input=data, stdout=subprocess.PIPE,
                          check=True, timeout=150).stdout


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", help="local RadishChat image built with the repository Dockerfile")
    args = parser.parse_args()
    cli = shutil.which("playwright-cli")
    require(cli and run(cli, "--version").strip() == b"0.1.27", "use @playwright/cli 0.1.27 on PATH")
    context = run("docker", "context", "show").decode().strip()
    endpoint = run("docker", "context", "inspect", context, "--format", "{{.Endpoints.docker.Host}}")
    require(endpoint.startswith(b"unix:///"), "use a local Docker context")
    engine = ["docker", "--context", context]
    image, proxy = [run(*engine, "image", "inspect", "--format", "{{.Id}}", "--", ref).decode().strip()
                    for ref in (args.image, "caddy:2.11.4-alpine")]
    print("candidate", image, "proxy", proxy, flush=True)
    with tempfile.TemporaryDirectory(prefix="rc-small-group-") as directory, ExitStack() as cleanup:
        work = Path(directory).resolve()
        for name in ("compose.acceptance.yaml", "Caddyfile.acceptance"):
            shutil.copyfile(HERE.parents[1] / "deploy" / name, work / name)
        project = "rcsmall" + secrets.token_hex(6)
        with socket.socket() as tcp:
            tcp.bind(("127.0.0.1", 0))
            port = tcp.getsockname()[1]
        origin = f"https://{HOST}:{port}"
        invite, password = secrets.token_hex(24), secrets.token_hex(16)
        env = {k: v for k, v in os.environ.items() if not k.startswith(("RADISHCHAT_", "COMPOSE_"))}
        env.update(RADISHCHAT_IMAGE=image, RADISHCHAT_ACCEPTANCE_INVITE=invite,
                   RADISHCHAT_ACCEPTANCE_PORT=str(port), PWTEST_DAEMON_SESSION_DIR=str(work / "daemon"))
        (work / "local.json").write_text(json.dumps({"services": {
            "caddy": {"image": proxy},
            "chat-a": {"healthcheck": {"interval": "1s"}, "environment": {
                "RADISHCHAT_REGISTRATION": "$FIXTURE_REGISTRATION", "RADISHCHAT_LOCK01_DEVICE_KEYS": "off",
                "RADISHCHAT_LOCK01_WEB": "off", "RADISHCHAT_LOCK02_TIMED_MESSAGES": "off"}},
        }}))

        def compose(*cmd, registration="off"):
            return run(*engine, "compose", "-p", project, "-f", "compose.acceptance.yaml", "-f", "local.json",
                       *cmd, cwd=work, env=dict(env, FIXTURE_REGISTRATION=registration))

        def browser(*cmd):
            return run(cli, "-s=" + project, *cmd, cwd=work, env=env)

        def phase(name):
            # Only the private temporary script holds the synthetic input. Never print CLI dumps.
            scenario = (HERE / "browser-scenario.js").read_text()
            script = work / "phase.js"
            inputs = json.dumps(dict(phase=name, invite=invite, password=password))
            script.write_text(f"async page => ({scenario})(page, {inputs})")
            try:
                raw = browser("--raw", "run-code", "--filename=" + str(script))
            except subprocess.CalledProcessError as err:
                # Only return the single error line. Browser dumps may contain typed values.
                lines = err.stdout.decode(errors="replace").splitlines()
                detail = lines[1] if len(lines) > 1 and lines[0] == "### Error" else "CLI failed"
                raise RuntimeError(detail.replace(invite, "[redacted]").replace(password, "[redacted]")[:180]) from None
            try:
                result = json.loads(raw)
            except ValueError:
                raise RuntimeError("invalid browser report for " + name) from None
            require(result.get("passed") == name, f"{name} failed at {result.get('step')}: {result.get('reason')}")
            print(json.dumps(result, ensure_ascii=False), flush=True)

        def check_logs():
            logs = compose("logs", "--no-color")
            for marker in (invite, password, "周日骑行", "南门碰面", "清晨小队"):
                require(marker.encode() not in logs, "fixture input in service log")

        cleanup.callback(compose, "down", "--volumes", "--timeout", "3")
        up = ("up", "--no-build", "--pull", "never", "-d", "--wait", "--wait-timeout", "45")
        compose(*up, "chat-a", "caddy", registration="invite")
        # Authenticate the disposable certificate and pin just this key in the temporary browser.
        for attempt in range(30):
            try:
                ca = compose("exec", "-T", "caddy", "cat", "/data/caddy/pki/authorities/local/root.crt")
                with socket.create_connection(("127.0.0.1", port), timeout=3) as tcp:
                    with ssl.create_default_context(cadata=ca.decode()).wrap_socket(tcp, server_hostname=HOST) as tls:
                        leaf = tls.getpeercert(binary_form=True)
                break
            except (OSError, subprocess.CalledProcessError):
                if attempt == 29:
                    raise
                time.sleep(0.25)
        key = run("openssl", "x509", "-inform", "der", "-pubkey", "-noout", data=leaf)
        pin = base64.b64encode(hashlib.sha256(run("openssl", "pkey", "-pubin", "-outform", "der", data=key)).digest())
        (work / "browser.json").write_text(json.dumps({"browser": {"launchOptions": {"args": [
            f"--host-resolver-rules=MAP {HOST} 127.0.0.1", "--no-proxy-server",
            "--ignore-certificate-errors-spki-list=" + pin.decode(),
        ]}}}))
        cleanup.callback(browser, "close")
        for phases in [("discussion", "request", "approve"), ("return",)]:
            browser("open", origin, "--browser=chrome", "--idle-timeout=180000", "--config=browser.json")
            browser("snapshot")
            for name in phases:
                phase(name)
            check_logs()
            if phases[0] == "discussion":
                browser("close")
                compose(*up, "--force-recreate", "chat-a", registration="off")
    print("P2_SMALL_GROUP_UI_PASSED")


if __name__ == "__main__":
    main()

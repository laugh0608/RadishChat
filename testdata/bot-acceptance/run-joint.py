"""Run the joint P2 rehearsal with a local image, native pingbot and isolated Chrome."""

import argparse
import base64
from contextlib import ExitStack, closing, contextmanager
import hashlib
import http.client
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
DEPLOY = HERE.parents[1] / "deploy"
MESSAGE = "明天七点在东门集合。"


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def run(*args, data=None, cwd=None, env=None):
    return subprocess.run(args, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          cwd=cwd, env=env, check=True, timeout=120).stdout


class Instance:
    def __init__(self, work, docker, image, proxy, cli, invite, password):
        self.work, self.docker, self.image, self.cli = work, docker, image, cli
        self.invite, self.password = invite, password
        self.project = "rcjoint" + secrets.token_hex(6)
        self.markers = [invite, password, MESSAGE, "东门见，记得带水。", "周末约跑"]
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            self.port = sock.getsockname()[1]
        # A loopback hostname lets native pingbot and Chrome verify the same
        # certificate and origin without changing host DNS or system trust.
        self.origin = f"https://localhost:{self.port}"
        self.env = {k: v for k, v in os.environ.items() if not k.startswith(("RADISHCHAT_", "COMPOSE_"))}
        self.env.update(RADISHCHAT_IMAGE=image, RADISHCHAT_ACCEPTANCE_PORT=str(self.port),
                        RADISHCHAT_ACCEPTANCE_INVITE=invite, PWTEST_DAEMON_SESSION_DIR=str(work / "daemon"))
        shutil.copyfile(DEPLOY / "compose.acceptance.yaml", work / "compose.acceptance.yaml")
        caddy = (DEPLOY / "Caddyfile.acceptance").read_text().replace("chat-a.radishchat.test", "localhost")
        (work / "Caddyfile.acceptance").write_text(caddy)
        (work / "local.json").write_text(json.dumps({"services": {
            "caddy": {"image": proxy},
            "chat-a": {"healthcheck": {"interval": "1s"}, "environment": {
                "RADISHCHAT_PUBLIC_URL": self.origin, "RADISHCHAT_LOCK01_DEVICE_KEYS": "off",
                "RADISHCHAT_LOCK01_WEB": "off", "RADISHCHAT_LOCK02_TIMED_MESSAGES": "off"}},
        }}))

    def compose(self, *args):
        return run(*self.docker, "compose", "-p", self.project, "-f", "compose.acceptance.yaml",
                   "-f", "local.json", *args, cwd=self.work, env=self.env)

    def browser(self, *args):
        return run(self.cli, "-s=" + self.project, *args, cwd=self.work, env=self.env)

    def start(self, cleanup):
        cleanup.callback(self.compose, "down", "--volumes", "--timeout", "3")
        self.compose("up", "--no-build", "--pull", "never", "-d", "--wait", "--wait-timeout", "45",
                     "chat-a", "caddy")
        for attempt in range(30):
            try:
                ca = self.compose("exec", "-T", "caddy", "cat", "/data/caddy/pki/authorities/local/root.crt")
                self.tls = ssl.create_default_context(cadata=ca.decode())
                with socket.create_connection(("127.0.0.1", self.port), timeout=3) as sock:
                    with self.tls.wrap_socket(sock, server_hostname="localhost") as tls:
                        leaf = tls.getpeercert(binary_form=True)
                break
            except (OSError, subprocess.CalledProcessError):
                if attempt == 29:
                    raise
                time.sleep(0.25)
        (self.work / "ca.pem").write_bytes(ca)
        key = run("openssl", "x509", "-inform", "der", "-pubkey", "-noout", data=leaf)
        spki = run("openssl", "pkey", "-pubin", "-outform", "der", data=key)
        pin = base64.b64encode(hashlib.sha256(spki).digest()).decode()
        (self.work / "browser.json").write_text(json.dumps({"browser": {"launchOptions": {"args": [
            "--no-proxy-server", "--ignore-certificate-errors-spki-list=" + pin,
        ]}}}))
        cleanup.callback(self.browser, "close")
        self.browser("open", self.origin, "--browser=chrome", "--idle-timeout=180000", "--config=browser.json")
        self.browser("snapshot")

    def ui(self, phase, **kwargs):
        script = self.work / "phase.js"
        scene = (HERE / "joint-browser.js").read_text()
        script.write_text(f"async page => ({scene})(page, {json.dumps(dict(phase=phase, **kwargs))})")
        # Keep cookies, synthetic credentials and any CLI dumps out of reports.
        try:
            result = json.loads(self.browser("--raw", "run-code", "--filename=" + str(script)))
        except (subprocess.CalledProcessError, ValueError):
            raise RuntimeError(f"browser step failed: {phase}") from None
        finally:
            script.unlink()
        require(result.get("phase") == phase, "unexpected browser result")
        return result.get("value")

    def api(self, path, status=200, *, cookie=None, token=None, grant=None, body=None):
        headers = {}
        if cookie:
            headers["Cookie"] = cookie
        if token:
            headers["Authorization"] = "Bearer " + token
        if grant:
            headers["X-RadishChat-Bot-Installation"] = grant
        if body is not None:
            headers.update({"Content-Type": "application/json", "Origin": self.origin})
        with closing(http.client.HTTPSConnection("localhost", self.port, context=self.tls, timeout=8)) as conn:
            conn.request("GET" if body is None else "POST", "/api/v1" + path,
                         None if body is None else json.dumps(body), headers)
            response = conn.getresponse()
            require(response.status == status, f"expected HTTP {status}, got {response.status}")
            raw = response.read()
            return json.loads(raw) if raw else None

    def maintenance(self, *args, rejected=None):
        try:
            raw = self.compose("exec", "-T", "chat-a", "radishchat", *args)
        except subprocess.CalledProcessError as error:
            if rejected and rejected.encode() in error.stderr:
                return
            raise RuntimeError("unexpected maintenance failure: " + args[0]) from None
        require(not rejected, "invalid maintenance action accepted")
        if args[0] == "account":
            return raw.decode().strip()
        return json.loads(raw) if raw else None

    def check_logs(self, extra=b""):
        logs = self.compose("logs", "--no-color") + extra
        for marker in self.markers:
            require(marker.encode() not in logs, "fixture marker in logs")


@contextmanager
def pingbot(instance, binary, room, token, grant):
    path = instance.work / "bot.token"
    path.write_text(token)
    require(path.stat().st_mode & 0o777 == 0o600, "token permissions")
    state = instance.work / "state"
    cursor = state / (hashlib.sha256((instance.origin + "\n" + grant).encode()).hexdigest() + ".cursor")
    env = dict(instance.env, RADISHCHAT_BOT_TOKEN_FILE=str(path))
    with subprocess.Popen([binary, "-instance", instance.origin, "-room", str(room), "-installation", grant,
                           "-state-dir", state, "-ca-file", instance.work / "ca.pem"], env=env,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as proc:
        try:
            yield proc, cursor
        finally:
            if proc.poll() is None:
                proc.terminate()
            try:
                output, _ = proc.communicate(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
                raise
            path.unlink()
            instance.check_logs(output)


def expect_exit(instance, proc, status):
    require(proc.wait(timeout=12) == 1, "unexpected pingbot exit")
    output = proc.stdout.read()
    instance.check_logs(output)
    require(f"HTTP {status}".encode() in output, "wrong pingbot stop reason")


def command(instance, data, after=None):
    token, grant = data["token"], data["grant"]
    events = f"/bot/rooms/{data['room']}/events"
    if after:
        events += "?after=" + after
    event = instance.ui("send")
    page = instance.api(events, token=token, grant=grant)
    require(len(page["events"]) == 1 and not page["hasMore"], "unexpected command count")
    row = page["events"][0]
    require(set(row) == {"id", "type", "version", "occurredAt", "payload"} and row["id"] == event
            and row["type"] == "command.requested" and row["version"] == 1
            and row["payload"] == {"command": "ping"}, "command shape")
    require(page["nextCursor"] != after, "cursor did not advance")
    return page


def verify_reply(instance, data, proc, cursor, page):
    previous = data["history"]
    instance.ui("history", count=len(previous) - 1)
    require(proc.poll() is None and cursor.read_text() == page["nextCursor"], "cursor mismatch")
    require(cursor.stat().st_mode & 0o777 == 0o600 and cursor.parent.stat().st_mode & 0o777 == 0o700,
            "cursor permissions")
    rows = [*previous, None]
    for cookie in data["cookies"]:
        result = instance.api(f"/rooms/{data['room']}/messages", cookie=cookie)
        require(not result["more"] and result["messages"][:-1] == previous, "history changed")
        reply = result["messages"][-1]
        require(reply["author"] == {"kind": "bot", "id": data["bot"], "displayName": "回声助手"}
                and reply["markdown"] == "pong" and reply["id"] > previous[-1]["id"], "wrong reply")
        require(rows[-1] is None or rows[-1] == reply, "histories disagree")
        rows[-1] = reply
    data["history"] = rows


def fresh_install(instance, data):
    old, token = data["grant"], data["token"]
    events = f"/bot/rooms/{data['room']}/events"
    grant = instance.ui("request", botId=data["bot"])
    require(grant and grant != old, "grant reused")
    instance.api(events, 404, token=token, grant=grant)
    instance.ui("approve")
    instance.api(events, 404, token=token, grant=old)
    require(instance.api(events, token=token, grant=grant)["events"] == [], "queue reused")
    data["grant"] = grant


def export_and_audit(instance, reporter, author, closed):
    cli = instance.maintenance
    export = ("ops", "data", "export", str(reporter["id"]), "--verified-username")
    output = ("--output", "/tmp/fixture-export.json")
    cli(*export, "cedar", *output, rejected="已核实的用户名与目标账号不匹配")
    instance.compose("exec", "-T", "chat-a", "test", "!", "-e", output[1])
    cli(*export, "basil", *output)
    cli(*export, "basil", *output, rejected="导出文件已存在")
    require(instance.compose("exec", "-T", "chat-a", "stat", "-c", "%a", output[1]).strip() == b"600",
            "export permissions")
    published = json.loads(instance.compose("exec", "-T", "chat-a", "cat", output[1]))
    fields = ("id", "reason", "createdAt", "status", "closedAt")
    require(published == {"account": dict(reporter, status="active"),
                          "reports": [{key: closed[key] for key in fields}]}, "export scope")
    entries = cli("ops", "audit", "--limit", "50")
    report = closed["id"]
    require(all(e["source"] == "maintenance_cli" for e in entries) and
            [(e["action"], e["result"], e["targetUserId"], e.get("reportId")) for e in reversed(entries)] == [
                ("report.review", "success", author, report),
                ("account.disable", "success", author, report),
                ("report.close", "account_disabled", author, report),
                ("account.reopen", "success", author, None),
                ("data.export", "success", reporter["id"], None),
            ], "unexpected audit trail")
    print("verified personal export, two refusals and five audit records", flush=True)


def govern(instance, data, proc):
    cli, api = instance.maintenance, instance.api
    owner, member, developer = data["cookies"]
    room, grant, token = data["room"], data["grant"], data["token"]
    author = data["human"]["author"]["id"]
    reporter = api("/me", cookie=member)
    require(reporter["username"] == "basil" and api("/me", cookie=developer)["id"] == author,
            "wrong governance roles")
    report = instance.ui("report")
    path = f"/rooms/{room}/messages/{data['human']['id']}/reports"
    require(api(path, cookie=member, body={"reason": "other"}) == {"id": report}, "duplicate case")
    api(path, 409, cookie=member, body={"reason": "spam"})
    reports = ("ops", "reports")
    cases = cli(*reports, "list", "--status", "open")
    require(len(cases) == 1 and cases[0] == {
        "id": report, "roomId": room, "messageId": data["human"]["id"], "reporterUserId": reporter["id"],
        "reason": "other", "status": "open", "createdAt": cases[0]["createdAt"]}, "wrong case metadata")
    review = cli(*reports, "review", str(report))
    require(review == {"report": cases[0], "evidence": {"authorUserId": author, "markdown": MESSAGE}},
            "wrong report evidence")
    close = (*reports, "close", str(report))
    closed = cli(*close, "account_disabled")
    require(closed == dict(cases[0], status="closed", decision="account_disabled", closedAt=closed["closedAt"])
            and closed["closedAt"] >= closed["createdAt"] and cli(*close, "account_disabled") == closed,
            "inconsistent report decision")
    cli(*close, "dismissed", rejected="无法改为所选结果")
    print("report, review, idempotent closure and disabled author", flush=True)
    api("/me", 401, cookie=developer)
    api(f"/rooms/{room}/messages", 401, cookie=developer)
    api("/login", 401, body={"username": "cedar", "password": instance.password})
    api("/bot/me", 401, token=token)
    api(f"/bot/rooms/{room}/events", 401, token=token, grant=grant)
    api(f"/rooms/{room}/bot-installations/{grant}/commands", 404, cookie=member,
        body={"command": "ping", "requestId": secrets.token_hex(16)})
    expect_exit(instance, proc, 401)
    instance.ui("disabled")
    require(api(f"/rooms/{room}/bot-installations?includePending=1", cookie=owner) == [], "retained grant")
    cli("account", "issue-recovery", str(author), rejected="当前状态 disabled")
    code = cli("account", "reopen", str(author))
    new_password = secrets.token_hex(16)
    instance.markers.extend([code, new_password])
    recovery = {"username": "cedar", "recoveryCode": code, "newPassword": new_password}
    api("/auth/local/recover", 401, body=dict(recovery, username="basil"))
    api("/auth/local/recover", 400, body=dict(recovery, newPassword=instance.password))
    fresh = instance.ui("recover", code=code, password=new_password, botId=data["bot"])
    instance.markers.append(fresh.split("=", 1)[1])
    api("/auth/local/recover", 401, body=recovery)
    api("/me", 401, cookie=developer)
    api("/login", 401, body={"username": "cedar", "password": instance.password})
    require(api("/me", cookie=fresh)["id"] == author, "account changed")
    api("/bot/me", 401, token=token)
    require(api(f"/bots/{data['bot']}/installations", cookie=fresh) == [], "grant revived")
    data["cookies"][2] = fresh
    data["new_password"] = new_password
    for cookie in data["cookies"]:
        require(api(f"/rooms/{room}/messages", cookie=cookie)["messages"] == data["history"],
                "history changed during governance")
    print("old sessions and Bot stopped, browser recovery, no restored grants", flush=True)
    export_and_audit(instance, reporter, author, closed)


def joint(instance, binary):
    data = instance.ui("setup", invite=instance.invite, password=instance.password)
    cookies, token, grant = data["cookies"], data["token"], data["grant"]
    instance.markers.extend([token, *(c.split("=", 1)[1] for c in cookies)])
    room = data["room"]
    history = f"/rooms/{room}/messages"
    events = f"/bot/rooms/{room}/events"
    instance.api(events, 404, token=token, grant=grant)
    instance.api(history, 401, token=token)
    require(instance.api(f"/rooms/{room}/bot-installations", cookie=cookies[1]) == [], "pending visible")
    instance.ui("approve")
    ordinary = instance.ui("ordinary")
    require(instance.api(events, token=token, grant=grant)["events"] == [], "human text became event")
    print("three sessions, pending denied, approved queue empty", flush=True)

    require(data["human"]["markdown"] == MESSAGE, "unexpected human message")
    data["history"] = [data["human"], ordinary]
    page = command(instance, data)
    with pingbot(instance, binary, room, token, grant) as (proc, cursor):
        verify_reply(instance, data, proc, cursor, page)
        print("independent pong, cursor and histories verified", flush=True)
        saved = cursor.read_text()
        current = instance.ui("rotate")
        require(current and current != token, "credential not rotated")
        instance.markers.append(current)
        instance.api("/bot/me", 401, token=token)
        instance.api(events, 401, token=token, grant=grant)
        expect_exit(instance, proc, 401)
    data["token"] = current
    require(cursor.read_text() == saved, "cursor changed on credential failure")
    page = command(instance, data, after=saved)
    with pingbot(instance, binary, room, current, grant) as (proc, resumed):
        require(resumed == cursor, "lost cursor scope")
        verify_reply(instance, data, proc, resumed, page)
        instance.ui("remove", grant=grant)
        instance.api("/bot/me", token=current)
        instance.api(events, 404, token=current, grant=grant)
        instance.api(events + "/" + page["events"][0]["id"] + "/reply", 404, token=current, grant=grant,
                     body={"markdown": "pong"})
        instance.api(f"/rooms/{room}/bot-installations/{grant}/commands", 404, cookie=cookies[1],
                     body={"command": "ping", "requestId": secrets.token_hex(16)})
        expect_exit(instance, proc, 404)
    print("credential rotation 401, restart and resume, installation removal 404", flush=True)
    fresh_install(instance, data)
    instance.api(events + "?after=" + cursor.read_text(), 400, token=current, grant=data["grant"])
    page = command(instance, data)
    with pingbot(instance, binary, room, current, data["grant"]) as (proc, fresh):
        require(fresh != cursor, "reused old cursor file")
        verify_reply(instance, data, proc, fresh, page)
        print("new installation, independent cursor, prior replies retained", flush=True)
        govern(instance, data, proc)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image")
    parser.add_argument("pingbot", type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    cli = shutil.which("playwright-cli")
    require(cli and run(cli, "--version").strip() == b"0.1.27", "use playwright-cli 0.1.27")
    context = run("docker", "context", "show").decode().strip()
    endpoint = run("docker", "context", "inspect", context, "--format", "{{.Endpoints.docker.Host}}")
    require(endpoint.startswith(b"unix:///"), "use a local Docker context")
    docker = ["docker", "--context", context]
    image, proxy = [run(*docker, "image", "inspect", "--format", "{{.Id}}", "--", name).decode().strip()
                    for name in (args.image, "caddy:2.11.4-alpine")]
    binary = args.pingbot.resolve(strict=True)
    print("candidate", image, "pingbot", hashlib.sha256(binary.read_bytes()).hexdigest(), flush=True)
    with tempfile.TemporaryDirectory(prefix="rc-joint-") as temp, ExitStack() as cleanup:
        instance = Instance(Path(temp).resolve(), docker, image, proxy, cli, secrets.token_hex(24), secrets.token_hex(16))
        instance.start(cleanup)
        joint(instance, binary)
    print("P2_BOT_JOINT_PASSED")


if __name__ == "__main__":
    main()

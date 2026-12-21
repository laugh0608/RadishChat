"""Exercise a local v11 -> v15 group upgrade and v11 rollback with two built images."""

import argparse
import base64
from contextlib import ExitStack, closing
import hashlib
import json
import os
import re
from pathlib import Path
import secrets
import shutil
import socket
import sqlite3
import ssl
import subprocess
import tempfile
import time

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
HOST = "chat-a.radishchat.test"


def run(*command, data=None, cwd=None, env=None):
    return subprocess.run(command, input=data, stdout=subprocess.PIPE, check=True,
                          cwd=cwd, env=env, timeout=120).stdout


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def check_db(path, data, version, messages, *, marker):
    path.write_bytes(data)
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        def scalar(sql):
            return db.execute(sql).fetchone()[0]

        require(scalar("PRAGMA user_version") == version, "wrong schema version")
        require(scalar("PRAGMA application_id") == marker, "wrong backup marker")
        require(scalar("PRAGMA integrity_check") == "ok" and not db.execute("PRAGMA foreign_key_check").fetchall(),
                "invalid database copy")
        require(scalar("SELECT count(*) FROM sessions") == 0, "backup retained sessions")
        members = db.execute("""SELECT username, joined_after_message_id, membership_id
            FROM members JOIN users ON user_id=users.id ORDER BY username""").fetchall()
        require([row[:2] for row in members] == [("alice", 0), ("bob", 3), ("carol", 0)], "wrong join boundaries")
        rows = db.execute("SELECT id, room_id, sender_id, body, request_id, sent_at FROM messages ORDER BY id").fetchall()
        require(len(rows) == messages, "unexpected message count")
        print(f"{path.stem} v{version} messages={len(rows)} boundaries=0/3/0 integrity=ok", flush=True)
        return members, rows


def business_rows(path):
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        return {table: db.execute(f"SELECT * FROM {table} ORDER BY 1,2").fetchall()
                for table in ("rooms", "members", "messages", "message_reports")}


def rotated_copy(tmp, before, data):
    result = check_db(tmp / "rotated.sqlite", data, 11, 5, marker=0)
    old, new = ({row[2] for row in rows[0]} for rows in (before, result))
    require(len(new) == 3 and not old.intersection(new) and all(len(key) == 32 for key in new),
            "membership identifiers not independently replaced")
    require(result[1] == before[1], "rotation changed messages")
    rows = business_rows(tmp / "rotated.sqlite")
    original = business_rows(tmp / "before.sqlite")
    # Compare every member column other than membership_id, including room and user IDs.
    with closing(sqlite3.connect(tmp / "rotated.sqlite")) as db:
        index = next(i for i, name, *_ in db.execute("PRAGMA table_info(members)") if name == "membership_id")
    for old_row, new_row in zip(original["members"], rows["members"]):
        require(old_row[:index] + old_row[index+1:] == new_row[:index] + new_row[index+1:],
                "rotation changed membership or join boundary")
    original["members"] = rows["members"]
    require(original == rows, "rotation changed room, messages or reports")
    return rows


def instance(engine, tmp, cleanup, project, subnet, env):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    local = dict(env, RADISHCHAT_ACCEPTANCE_SUBNET=subnet + ".0/24",
                 RADISHCHAT_ACCEPTANCE_PROXY_IP=subnet + ".10")

    def compose(*cmd, image=None, registration="off", public_port=port):
        return run(*engine, "compose", "-p", project, "-f", "compose.acceptance.yaml", "-f", "override.json",
                   *cmd, cwd=tmp, env=dict(local, RADISHCHAT_IMAGE=image or local["RADISHCHAT_IMAGE"],
                                          RADISHCHAT_ACCEPTANCE_PORT=str(public_port),
                                          FIXTURE_REGISTRATION=registration))

    cleanup.callback(compose, "down", "--volumes", "--timeout", "3")
    compose("up", "--no-build", "--pull", "never", "-d", "caddy")
    # Validate each ephemeral leaf against this project's CA before pinning it in Chrome.
    for attempt in range(30):
        try:
            ca = compose("exec", "-T", "caddy", "sh", "-ec",
                         "cert=/data/caddy/pki/authorities/local/root.crt; test -s $cert && cat $cert")
            tls = ssl.create_default_context(cadata=ca.decode())
            with socket.create_connection(("127.0.0.1", port), timeout=3) as tcp:
                with tls.wrap_socket(tcp, server_hostname=HOST) as connection:
                    leaf = connection.getpeercert(binary_form=True)
            break
        except (OSError, subprocess.CalledProcessError):
            if attempt == 29:
                raise
            time.sleep(0.25)
    key = run("openssl", "x509", "-inform", "der", "-pubkey", "-noout", data=leaf)
    spki = run("openssl", "pkey", "-pubin", "-outform", "der", data=key)
    return compose, f"https://{HOST}:{port}", base64.b64encode(hashlib.sha256(spki).digest()).decode()


def maintenance(engine, compose, image, command, data=None):
    target = compose("ps", "-aq", "chat-a", image=image).decode().strip()
    require(len(target) == 64, "expected one fixture container")
    status = run(*engine, "container", "inspect", "--format", "{{.State.Status}}", target).strip()
    require(status == (b"exited" if data is None else b"created"), "unexpected maintenance target state")
    mount = target + (":ro" if data is None else "")
    return run(*engine, "run", "--rm", "-i", "--pull", "never", "--network", "none",
               "--volumes-from", mount, "--entrypoint", "sh", image, "-ec", command, data=data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("p2", help="local image built from 6fc2d1e")
    parser.add_argument("p3", help="local image built from b5bb988")
    parser.add_argument("--same-origin", type=int, nargs="?", const=6, choices=(6, 58, 59),
                        help="reconnect the delayed tab at this restored message ID (default 6, exit 2 for stale state)")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--simulate-restore", action="store_true",
                      help="rotate memberships only in the stopped, synthetic v11 restore")
    mode.add_argument("--candidate", help="use this local candidate restore command on the P2 backup")
    parser.add_argument("--paired", action="store_true", help="also use candidate service and Web on both sides")
    parser.add_argument("--prior-page", action="store_true",
                        help="keep the supplied P3 page running until the paired candidate takes over")
    parser.add_argument("--order", choices=("list-first", "read-first"),
                        help="order of real list/old read responses on same-origin rotated restore")
    parser.add_argument("--switch-account", action="store_true", help="login as the other synthetic member")
    parser.add_argument("--races", action="store_true", help="also exercise revocation and delayed successes")
    args = parser.parse_args()
    if args.races and (not args.order or args.switch_account):
        parser.error("--races requires a same-account --order case")
    rotate = bool(args.simulate_restore or args.candidate)
    if args.paired and not (args.candidate and args.same_origin):
        parser.error("--paired requires --candidate and --same-origin")
    if args.prior_page and (not args.paired or args.switch_account):
        parser.error("--prior-page requires --paired and a same-account case")
    if bool(args.order) != bool(rotate and args.same_origin):
        parser.error("--order is required only for rotating same-origin restores")
    if args.switch_account and (args.order != "list-first" or args.same_origin != 6):
        parser.error("the account switch probe requires --order list-first --same-origin 6")
    context = run("docker", "context", "show").decode().strip()
    endpoint = run("docker", "context", "inspect", context, "--format", "{{.Endpoints.docker.Host}}")
    require(endpoint.startswith(b"unix:///"), "use a local Docker context")
    engine = ["docker", "--context", context]
    p2, p3, caddy = [run(*engine, "image", "inspect", "--format", "{{.Id}}", "--", ref).decode().strip()
                     for ref in (args.p2, args.p3, "caddy:2.11.4-alpine")]
    restore_image = p2
    if args.candidate:
        restore_image = run(*engine, "image", "inspect", "--format", "{{.Id}}", "--", args.candidate).decode().strip()
        print(f"restore {restore_image}", flush=True)
        if args.paired and not args.prior_page:
            p3 = restore_image
    rollback_image = restore_image if args.paired else p2
    require(p2 != p3, "provide two different images")
    print(f"P2 {p2}\nP3 {p3}\nCaddy {caddy}", flush=True)
    cli = shutil.which("playwright-cli")
    require(cli and run(cli, "--version").strip() == b"0.1.25", "use @playwright/cli 0.1.25 on PATH")
    with tempfile.TemporaryDirectory(prefix="rc-upgrade-") as directory, ExitStack() as cleanup:
        tmp = Path(directory).resolve()
        for name in ("compose.acceptance.yaml", "Caddyfile.acceptance"):
            shutil.copyfile(ROOT / "deploy" / name, tmp / name)
        invite = secrets.token_hex(24)
        env = {k: v for k, v in os.environ.items() if not k.startswith(("RADISHCHAT_", "COMPOSE_"))}
        env.update(RADISHCHAT_IMAGE=p2, RADISHCHAT_ACCEPTANCE_INVITE=invite, PWTEST_DAEMON_SESSION_DIR=str(tmp / "daemon"))
        project = "rcupgrade" + secrets.token_hex(6)
        (tmp / "override.json").write_text(json.dumps({"services": {
            "caddy": {"image": caddy},
            "chat-a": {"healthcheck": {"interval": "1s"}, "environment": {"RADISHCHAT_REGISTRATION": "$FIXTURE_REGISTRATION",
                                       "RADISHCHAT_LOCK01_DEVICE_KEYS": "off", "RADISHCHAT_LOCK01_WEB": "off",
                                       "RADISHCHAT_LOCK02_TIMED_MESSAGES": "off"}},
        }}))
        source, origin, pin = instance(engine, tmp, cleanup, project + "-source", "172.30.245", env)
        restored, rollback, other_pin = instance(engine, tmp, cleanup, project + "-restore", "172.30.246", env)
        up = ("up", "--no-build", "--pull", "never", "--wait", "--wait-timeout", "45", "chat-a")
        source(*up, registration="invite")
        config = {"browser": {"launchOptions": {"args": [
            f"--host-resolver-rules=MAP {HOST} 127.0.0.1", "--no-proxy-server",
            f"--ignore-certificate-errors-spki-list={pin},{other_pin}",
        ]}}}
        (tmp / "browser.json").write_text(json.dumps(config))

        def browser(*cmd):
            return run(cli, "-s=" + project, *cmd, cwd=tmp, env=env)

        def check_logs(stack, image):
            logs = stack("logs", "--no-color", image=image)
            require(all(item not in logs for item in (invite.encode(), b"upgrade-fixture-only", b"RC_UPGRADE_")),
                    "fixture marker in logs")

        def phase(name, **params):
            scenario = (HERE / "browser-scenario.js").read_text()
            script = tmp / "phase.js"
            script.write_text(f"async page => ({scenario})(page, {json.dumps(name)}, {json.dumps(params)})")
            result = browser("--raw", "run-code", "--filename=" + str(script))
            try:
                report = json.loads(result)
            except ValueError:
                raise RuntimeError(f"invalid browser result for {name}") from None
            if "failure" in report:
                raise RuntimeError(f"{name}: {report['failure'].replace(invite, '[redacted]')}")
            require(report.get("phase") == name, f"unexpected browser result for {name}")
            print(name, report["checks"], flush=True)
            return report.get("state")

        cleanup.callback(browser, "close")
        browser("open", origin, "--browser=chrome", "--idle-timeout=120000", "--config=browser.json")
        state = phase("v11", invite=invite)
        source("stop", "chat-a")
        check_logs(source, p2)
        backup = "radishchat backup /tmp/snapshot && cat /tmp/snapshot"
        snapshot = maintenance(engine, source, p2, backup)
        # 6fc2d1e used CopyDatabase for both operations. Only newer backup commands set RCBK.
        before = check_db(tmp / "before.sqlite", snapshot, 11, 5, marker=0)

        restored("create", "--no-build", "--pull", "never", "chat-a")
        copy = maintenance(engine, restored, restore_image,
                           "umask 077; cat > /tmp/snapshot; radishchat restore /tmp/snapshot >&2; "
                           'cat "$RADISHCHAT_DATABASE"', snapshot)
        if args.candidate:
            rotated = rotated_copy(tmp, before, copy)
        else:
            require(check_db(tmp / "restored.sqlite", copy, 11, 5, marker=0) == before, "restore changed group data")

        if args.simulate_restore:
            # Never touch the original volume or the backup. This directory belongs to this run only.
            path = tmp / "simulated.sqlite"
            path.write_bytes(copy)
            with closing(sqlite3.connect(path)) as db, db:
                db.execute("UPDATE members SET membership_id=lower(hex(randomblob(16)))")
            rotated = rotated_copy(tmp, before, path.read_bytes())
            written = maintenance(engine, restored, p2,
                                  'test -s "$RADISHCHAT_DATABASE"; cat > "$RADISHCHAT_DATABASE"; cat "$RADISHCHAT_DATABASE"',
                                  path.read_bytes())
            require(written == path.read_bytes(), "wrong synthetic volume contents")

        source(*up, image=p3)
        phase("v15", state=state)
        if args.same_origin:
            state = phase("prepare-tabs", state=state)
        source("stop", "chat-a", image=p3)
        after = check_db(tmp / "after.sqlite", maintenance(engine, source, p3, backup),
                         15, 58 if args.same_origin else 56, marker=0x5243424B)
        require(after[0] == before[0] and after[1][:5] == before[1], "upgrade changed original membership or history")

        check_logs(source, p3)
        if args.same_origin:
            source("stop", "caddy", image=p3)
            # Keep the restored volume and its pinned certificate, change both proxy and public URL.
            restored(*up, "caddy", image=rollback_image, public_port=origin.rsplit(":", 1)[1])
            if args.paired:
                # Compare the actual entry served through the proxy with the restored container.
                html = restored("exec", "-T", "chat-a", "cat", "/app/web/index.html", image=rollback_image)
                entries = re.findall(r'<script type="module"[^>]* src="(/assets/[^"]+\.js)"', html.decode())
                require(len(entries) == 1, "missing candidate entry script")
                state.update(target=entries[0], digest=hashlib.sha256(html).hexdigest())
                require((state["target"] != state["upgraded"]) == args.prior_page, "wrong upgrade script")
                print(f"entry {state['upgraded']} -> {state['target']} sha256={state['digest']}", flush=True)
            stale = phase("rollback", state=state, origin=origin, reconnectAt=args.same_origin,
                          rotated=rotate, paired=args.paired, priorPage=args.prior_page, order=args.order,
                          switchAccount=args.switch_account, races=args.races)
            require(isinstance(stale, bool), "missing two-tab diagnosis")
        else:
            restored(*up)
            phase("rollback", state=state, origin=rollback, rotated=rotate)
            if rotate:
                restored("stop", "chat-a")
                checked = maintenance(engine, restored, p2, backup)
                check_db(tmp / "checked.sqlite", checked, 11, 5, marker=0)
                require(business_rows(tmp / "checked.sqlite") == rotated, "rejected request mutated business data")
        check_logs(restored, rollback_image)
    if args.same_origin:
        if rotate:
            if stale:
                print("GROUP_ACCOUNT_MISMATCH")
                raise SystemExit(3)
            print("GROUP_ROTATED_TABS_PASSED")
            return
        if stale:
            print("GROUP_SAME_ORIGIN_STALE_STATE")
            raise SystemExit(2)
        print("GROUP_SAME_ORIGIN_CLEAN")
    else:
        print("GROUP_ROTATED_ACCESS_PASSED" if rotate else "GROUP_UPGRADE_ROLLBACK_PASSED")


if __name__ == "__main__":
    main()

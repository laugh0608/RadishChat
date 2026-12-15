#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo 'Usage: bash testdata/lock-01-delivery/run-candidate-acceptance.sh LOCAL_IMAGE' >&2
  exit 2
fi
command -v npx >/dev/null
probe_sources=$(cd -- "$(dirname -- "$0")" && pwd)
repo_dir=$(cd -- "$probe_sources/../.." && pwd)
docker_context=$(docker context show)
docker_endpoint=$(docker context inspect "$docker_context" --format '{{.Endpoints.docker.Host}}')
case "$docker_endpoint" in
  unix:///*) ;;
  *) echo 'Candidate acceptance requires a local Unix-socket Docker context.' >&2; exit 2 ;;
esac
engine=(docker --context "$docker_context")
# Pin the already built image by ID for both inspection and Compose startup.
image=$("${engine[@]}" image inspect --format '{{.Id}}' "$1")
"${engine[@]}" image inspect caddy:2.11.4-alpine >/dev/null

umask 077
probe_dir=$(mktemp -d "${TMPDIR:-/tmp}/radish-lock01-acceptance.XXXXXX")
project=$(basename "$probe_dir" | tr '[:upper:].' '[:lower:]-')
preview=on
compose_started=false
browser_started=false
cli="$probe_dir/node_modules/.bin/playwright-cli"
export PWTEST_DAEMON_SESSION_DIR="$probe_dir/daemon"

compose() {
  LOCK01_CANDIDATE_IMAGE="$image" LOCK01_CANDIDATE_ENABLED="$preview" \
    "${engine[@]}" compose --project-name "$project" --project-directory "$probe_dir" \
    --env-file "$probe_dir/compose.env" -f "$probe_dir/compose.acceptance.yaml" -f "$probe_dir/preview.yaml" "$@" </dev/null
}
cleanup() {
  local result=$?
  if [ "$browser_started" = true ]; then
    "$cli" -s=lock01candidate close >/dev/null 2>&1 || result=1
  fi
  if [ "$compose_started" = true ]; then
    compose down --volumes --remove-orphans --timeout 3 >/dev/null || result=1
  fi
  cd "$repo_dir"
  rm -rf -- "$probe_dir"
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

port=${RADISHCHAT_ACCEPTANCE_PORT:-$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')}
host=chat-a.radishchat.test
origin="https://$host:$port"
cp "$repo_dir/deploy/compose.acceptance.yaml" "$probe_dir/"
cat > "$probe_dir/compose.env" <<EOF
RADISHCHAT_IMAGE=$image
RADISHCHAT_ACCEPTANCE_PORT=$port
RADISHCHAT_ACCEPTANCE_INVITE=$(openssl rand -hex 24)
EOF
cat > "$probe_dir/preview.yaml" <<'EOF'
services:
  chat-a:
    image: ${LOCK01_CANDIDATE_IMAGE:?}
    environment:
      RADISHCHAT_REGISTRATION: "on"
      RADISHCHAT_LOCK01_DEVICE_KEYS: ${LOCK01_CANDIDATE_ENABLED:?}
      RADISHCHAT_LOCK01_WEB: ${LOCK01_CANDIDATE_ENABLED:?}
EOF
cat > "$probe_dir/Caddyfile.acceptance" <<'EOF'
{
	admin off
	auto_https disable_redirects
	skip_install_trust
}

https://chat-a.radishchat.test {
	tls internal
	encode {
		gzip
		match {
			header Content-Type application/wasm*
		}
	}
	reverse_proxy chat-a:8080 {
		flush_interval -1
	}
}
EOF

npm install --prefix "$probe_dir" --cache "$probe_dir/npm-cache" --ignore-scripts --no-save --no-audit --no-fund @playwright/cli@0.1.25
"${engine[@]}" run --rm --network none --entrypoint sh "$image" -ec 'cd /app/web && sha256sum index.html assets/*' \
  > "$probe_dir/assets.sha256"
printf 'RadishChat candidate %s\n' "$image"

compose_started=true
compose up --no-build --pull never -d --wait chat-a caddy
compose exec -T caddy cat /data/caddy/pki/authorities/local/root.crt > "$probe_dir/ca.pem"
check_delivery() {
  python3 "$probe_sources/check-web-delivery.py" "$origin" "$probe_dir/assets.sha256" \
    --ca-file "$probe_dir/ca.pem" --connect-address 127.0.0.1 "$@"
}
check_delivery --require-gzip

tls_connect() {
  openssl s_client -connect "127.0.0.1:$port" -servername "$host" -verify_return_error "$@" </dev/null
}
# Keep SNI fixed so the wrong-host test checks the same leaf certificate.
if tls_connect -verify_hostname "$host" >"$probe_dir/tls.log" 2>&1 ||
    [[ $(< "$probe_dir/tls.log") != *"unable to get local issuer certificate"* &&
       $(< "$probe_dir/tls.log") != *"self-signed certificate in certificate chain"* ]]; then
  echo 'Expected the system trust store to reject the disposable CA.' >&2
  exit 1
fi
if tls_connect -CAfile "$probe_dir/ca.pem" -verify_hostname wrong.radishchat.test >"$probe_dir/tls.log" 2>&1 ||
    [[ $(< "$probe_dir/tls.log") != *"hostname mismatch"* ]]; then
  echo 'Expected the disposable certificate to fail hostname verification.' >&2
  exit 1
fi

# Use the verified leaf key in Chromium without changing the Mac trust store.
spki=$(tls_connect -CAfile "$probe_dir/ca.pem" -verify_hostname "$host" 2>/dev/null \
  | openssl x509 -pubkey -noout | openssl pkey -pubin -outform DER | openssl dgst -sha256 -binary | openssl base64 -A)
echo 'LOCK01_LOCAL_TLS_VALIDATED'
printf '{"browser":{"launchOptions":{"args":["--host-resolver-rules=MAP %s 127.0.0.1","--ignore-certificate-errors-spki-list=%s","--no-proxy-server"]}}}\n' \
  "$host" "$spki" > "$probe_dir/browser.json"
cd "$probe_dir"
browser_started=true
"$cli" -s=lock01candidate open "$origin" --browser=chrome --idle-timeout=60000 --config="$probe_dir/browser.json"
"$cli" -s=lock01candidate --raw run-code --filename="$probe_sources/browser-product.js" | tee "$probe_dir/browser-result.json"
python3 -c 'import json,sys; sys.exit(0 if json.load(sys.stdin).get("result") == "LOCK01_PRODUCT_WEB_PASSED" else 1)' \
  < "$probe_dir/browser-result.json"
if [[ $(compose logs --no-color chat-a) == *LOCK01_WEB_* ]]; then
  echo 'Application logs contained an encrypted-message fixture marker.' >&2
  exit 1
fi

ordinary_api() {
  curl --silent --show-error --fail --max-time 15 --noproxy '*' --resolve "$host:$port:127.0.0.1" \
    --cacert "$probe_dir/ca.pem" --cookie "$probe_dir/ordinary.cookies" --cookie-jar "$probe_dir/ordinary.cookies" \
    --header "Origin: $origin" --header 'Content-Type: application/json' "$@"
}
login_fixture() {
  : > "$probe_dir/ordinary.cookies"
  ordinary_api --data '{"username":"alice","password":"fixture-only-password"}' "$origin/api/v1/login" >/dev/null
}
login_fixture
room=$(ordinary_api --data '{"username":"bob"}' "$origin/api/v1/rooms/direct" | python3 -c 'import json,sys; print(int(json.load(sys.stdin)["id"]))')
ordinary_api --data '{"markdown":"LOCK01_ORDINARY_HISTORY","requestId":"fixture-ordinary-rollback"}' \
  "$origin/api/v1/rooms/$room/messages" >/dev/null

preview=off
compose up --no-build --pull never -d --wait --force-recreate chat-a
check_delivery --disabled
login_fixture
ordinary_api "$origin/api/v1/rooms/$room/messages" | python3 -c '
import json, sys
messages = json.load(sys.stdin)["messages"]
if [item["markdown"] for item in messages] != ["LOCK01_ORDINARY_HISTORY"]:
    sys.exit("Ordinary message history did not survive the preview rollback.")
'
echo 'LOCK01_ORDINARY_HISTORY_PASSED'
echo 'LOCK01_CANDIDATE_ACCEPTANCE_PASSED'

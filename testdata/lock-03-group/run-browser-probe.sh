#!/usr/bin/env bash
set -euo pipefail

repo_dir=$(cd -- "$(dirname -- "$0")/../.." && pwd)
probe_dir=$(mktemp -d "${TMPDIR:-/tmp}/radish-lock03.XXXXXX")
trap 'rm -rf -- "$probe_dir"' EXIT

npm install --prefix "$probe_dir" --cache "$probe_dir/npm-cache" --ignore-scripts --no-save --no-audit --no-fund \
  @playwright/cli@0.1.25
cd "$repo_dir"
GOCACHE="${GOCACHE:-$probe_dir/go-cache}" LOCK03_PLAYWRIGHT_CLI="$probe_dir/node_modules/.bin/playwright-cli" \
  go test -mod=readonly -tags=lock01probe,lock01browser \
  -run '^TestLOCK03(BrowserGroupProbe|RestrictedDelivery|Membership|BackupIsolation)$' -count=1 -v ./internal/chat

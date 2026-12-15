#!/usr/bin/env bash
set -euo pipefail

probe_sources=$(cd -- "$(dirname -- "$0")" && pwd)
repo_dir=$(cd -- "$probe_sources/../.." && pwd)
probe_dir=$(mktemp -d "${TMPDIR:-/tmp}/radish-lock01-web.XXXXXX")
trap 'rm -rf -- "$probe_dir"' EXIT

npm install --prefix "$probe_dir" --cache "$probe_dir/npm-cache" --ignore-scripts --no-save --no-audit --no-fund \
  @matrix-org/matrix-sdk-crypto-wasm@19.0.1 @playwright/cli@0.1.25
npm --prefix "$repo_dir/web" run build -- --outDir "$probe_dir/dist"
mkdir "$probe_dir/entry"
cp "$probe_sources"/{web-probe.html,browser-entry.mjs,browser-crypto.mjs,browser-chat.mjs} "$probe_dir/entry/"
cat > "$probe_dir/entry/vite.config.mjs" <<'EOF'
export default {
  build: {
    assetsInlineLimit: 0,
    rolldownOptions: {
      input: new URL('./web-probe.html', import.meta.url).pathname,
      output: { entryFileNames: 'assets/lock01-entry-[hash].js' },
    },
  },
};
EOF
node "$repo_dir/web/node_modules/vite/bin/vite.js" build "$probe_dir/entry" --outDir "$probe_dir/probe-dist"
cp -R "$probe_dir/probe-dist/assets/." "$probe_dir/dist/assets/"

cd "$repo_dir"
GOCACHE="${GOCACHE:-$probe_dir/go-cache}" LOCK01_WEB_DIR="$probe_dir/dist" \
  LOCK01_PLAYWRIGHT_CLI="$probe_dir/node_modules/.bin/playwright-cli" \
  go test -mod=readonly -tags=lock01probe,lock01browser \
  -run "${LOCK01_BROWSER_TESTS:-^TestLOCK01Browser(Integration|ConfirmedChat|ProductionWeb)$}" -count=1 -v ./internal/chat

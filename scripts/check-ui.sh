#!/usr/bin/env bash
# 網頁管理的瀏覽器實測：在 Playwright 的官方映像檔裡（已含 Chromium），對新建、空的 Docker／Node 主機執行。需要 docker。
#   scripts/check-ui.sh [截圖資料夾]      預設 admin-ui-shots/（.gitignore 已排除）
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=1.63.0
OUT=${1:-admin-ui-shots}
mkdir -p "$OUT"
NODE=$(cd "$(dirname "$(command -v node)")/.." && pwd)
CACHE=${FD_UI_CACHE:-$HOME/.cache/fd-ui-test}
[ -d "$CACHE/node_modules/playwright" ] || npm install --prefix "$CACHE" --no-save --silent "playwright@$VERSION"
docker run --rm --init --ipc=host -v "$PWD:/repo:ro" -v "$NODE:/opt/node:ro" -v "$CACHE/node_modules:/node_modules:ro" -v "$(cd "$OUT" && pwd):/shots" -w /repo \
  -e PATH=/opt/node/bin:/usr/local/bin:/usr/bin:/bin "mcr.microsoft.com/playwright:v$VERSION-noble" bash -c '
  set -euo pipefail
  run() {
    dir=$(mktemp -d)
    FD_DATA_DIR=$dir FD_HOST=127.0.0.1 FD_PORT=$2 FD_SETUP_TOKEN=ui-setup-token-0123456789 node docker/src/server.ts > "$dir/log" 2>&1 &
    for _ in $(seq 1 60); do curl -sf "http://127.0.0.1:$2/api/v1/info" > /dev/null && break; sleep 0.2; done
    node "$1" "http://127.0.0.1:$2" ui-setup-token-0123456789 "/shots"
  }
  pids=
  port=18090
  for script in scripts/check-admin-*.mjs; do run "$script" $port > "/tmp/$port.log" 2>&1 & pids="$pids $!:$port:$script"; port=$((port + 1)); done
  failed=0
  for p in $pids; do
    IFS=: read -r pid port script <<< "$p"
    if wait "$pid"; then echo "PASS $script（$(grep -c "✓" "/tmp/$port.log") 項）"; else failed=1; echo "FAIL $script"; cat "/tmp/$port.log"; fi
  done
  exit $failed'

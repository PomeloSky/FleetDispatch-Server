#!/usr/bin/env bash
# 在本機重現 CI 的相容性矩陣（.github/workflows/conformance.yml）。每一輪都用新的暫存資料夾與空的資料庫，
# 服務只綁定 127.0.0.1 或容器內部，結束時清理自己建立的容器、網路與資料夾。不連任何正式主機。
#
#   scripts/test-local.sh node                     Docker／Node 版（需要 Node 24）
#   scripts/test-local.sh cloudflare               Wrangler 本機 D1（需要先 npm ci）
#   scripts/test-local.sh php-sqlite [8.4]         PHP＋SQLite（需要 docker）
#   scripts/test-local.sh php-mysql 8.4 mariadb:10.6
#   scripts/test-local.sh php-mysql 8.1 mysql:8.0
#   scripts/test-local.sh all                      以上全部（依序）
#   scripts/test-local.sh quick                    以上全部，同時執行（各自的連接埠與容器互不相干）
#   FD_ROUNDS=5 scripts/test-local.sh php-sqlite   連跑五輪，任何一輪失敗就以失敗結束
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
TOKEN=local-setup-token-0123456789
ADMIN=/console-local
NODE=$(dirname "$(command -v node)")/..
NODE=$(cd "$NODE" && pwd)

[ "$(node -p 'parseInt(process.versions.node)')" -ge 24 ] || { echo "需要 Node 24 以上（目前是 $(node -v)）" >&2; exit 2; }

wait_ready() { for _ in $(seq 1 120); do curl -sf "$1" > /dev/null && return 0; sleep 0.5; done; echo "主機沒有啟動：$1" >&2; return 1; }
conformance() { FD_BASE=$1 FD_SETUP_TOKEN=$TOKEN FD_ADMIN_PATH=$ADMIN node --test conformance/api.test.mjs conformance/web.test.mjs; }
LOCAL_TESTS="conformance/deployment-local.test.mjs conformance/two-step-local.test.mjs conformance/migration-v3-local.test.mjs conformance/web-session-local.test.mjs conformance/rate-limit-local.test.mjs conformance/history-retention-local.test.mjs"

run_node() (
  tmp=$(mktemp -d); pid=
  trap '[ -n "$pid" ] && kill $pid 2>/dev/null; rm -rf "$tmp"' EXIT
  FD_DATA_DIR=$tmp/data FD_SETUP_TOKEN=$TOKEN FD_ADMIN_PATH=$ADMIN FD_PORT=18080 FD_HOST=127.0.0.1 node docker/src/server.ts > "$tmp/server.log" 2>&1 & pid=$!
  wait_ready http://127.0.0.1:18080/api/v1/info
  conformance http://127.0.0.1:18080 || { cat "$tmp/server.log"; exit 1; }
  # shellcheck disable=SC2086
  FD_LOCAL_VARIANTS=node node --test conformance/routes.test.mjs conformance/migration-node.test.mjs $LOCAL_TESTS
)

run_cloudflare() (
  tmp=$(mktemp -d); pid=
  trap '[ -n "$pid" ] && kill -- -$pid 2>/dev/null; rm -rf "$tmp"' EXIT
  WRANGLER_SEND_METRICS=false setsid npx wrangler dev --config cloudflare/wrangler.toml --local --port 18787 --ip 127.0.0.1 --persist-to "$tmp/d1" \
    --var "FD_SETUP_TOKEN:$TOKEN" --var "FD_ADMIN_PATH:$ADMIN" > "$tmp/wrangler.log" 2>&1 & pid=$!
  wait_ready http://127.0.0.1:18787/api/v1/info || { cat "$tmp/wrangler.log"; exit 1; }
  conformance http://127.0.0.1:18787 || { tail -50 "$tmp/wrangler.log"; exit 1; }
  node --test conformance/migration-d1.test.mjs
)

php_image() {
  docker build -q --build-arg "V=$1" -t "fd-test-php:$1" - > /dev/null <<'D'
ARG V
FROM php:${V}-cli
RUN docker-php-ext-install pdo_mysql > /dev/null
RUN echo 'error_reporting=-1' > /usr/local/etc/php/conf.d/ci.ini
D
}

# 容器內執行：$1 = sqlite 或 mysql
php_inner() {
  for f in php/src/*.php php/public/index.php php/config.sample.php; do php -l "$f" > /dev/null; done
  mkdir -p /tmp/fd
  if [ "$1" = sqlite ]; then db="'dsn' => 'sqlite:/tmp/fd/fd.sqlite'"; else
    db="'dsn' => 'mysql:host=$FD_DB;port=3306;dbname=fleetdispatch;charset=utf8mb4', 'user' => 'fleetdispatch', 'password' => 'fd-local-password'"; fi
  echo "<?php return ['setup_token' => '$TOKEN', 'db' => [$db], 'admin_path' => '$ADMIN'];" > /tmp/fd/config.php
  FD_PHP_CONFIG=/tmp/fd/config.php php -S 127.0.0.1:8080 php/public/index.php > /tmp/fd/php.log 2>&1 &
  wait_ready http://127.0.0.1:8080/api/v1/info
  conformance http://127.0.0.1:8080 || { grep -v ' \[[0-9]*\]: ' /tmp/fd/php.log | tail -50; exit 1; }
  if grep -E 'PHP (Warning|Notice|Deprecated|Fatal)' /tmp/fd/php.log; then echo 'PHP 有警告' >&2; exit 1; fi
  cp -R php /tmp/fd/app; rm -f /tmp/fd/app/config.php
  php -S 127.0.0.1:8081 /tmp/fd/app/public/index.php > /tmp/fd/install.log 2>&1 &
  for _ in $(seq 1 30); do curl -s -o /dev/null http://127.0.0.1:8081/ && break; sleep 0.5; done
  FD_BASE=http://127.0.0.1:8081 FD_APP_DIR=/tmp/fd/app FD_INSTALL_DB=$1 FD_DB_HOST=${FD_DB:-} FD_DB_PORT=3306 FD_DB_NAME=fd_install \
    FD_DB_USER=fleetdispatch FD_DB_PASSWORD=fd-local-password node --test conformance/php-install.test.mjs
  # shellcheck disable=SC2086
  if [ "$1" = sqlite ]; then FD_LOCAL_VARIANTS=php node --test conformance/migration-php.test.mjs $LOCAL_TESTS
  else FD_LOCAL_VARIANTS=mysql FD_DB_HOST=$FD_DB FD_DB_NAME=fd_migrate FD_DB_USER=fleetdispatch FD_DB_PASSWORD=fd-local-password FD_DB_DML_USER=fd_dml \
    node --test --test-concurrency=1 conformance/migration-v3-local.test.mjs conformance/deployment-local.test.mjs conformance/upgrade-mysql-local.test.mjs; fi
}

php_run() { # 版本 類型 [docker 參數…]
  local v=$1 kind=$2; shift 2
  docker run --rm --init "$@" -v "$ROOT:/repo:ro" -v "$NODE:/opt/node:ro" -w /repo -e PATH=/opt/node/bin:/usr/local/bin:/usr/bin:/bin \
    "fd-test-php:$v" bash scripts/test-local.sh __inner "$kind"
}

run_php_sqlite() { php_image "$1"; php_run "$1" sqlite; }

# 文件（docs/setup-php-mysql.md §4）建議的最小權限：整套測試與安裝精靈都以這些權限執行（遷移測試要清空資料庫，另外給全部權限）
LEAST='SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX'
run_php_mysql() (
  name=fd-test-$$; php_image "$1"
  old=
  trap '[ -n "$old" ] && rm -rf "$old"; docker rm -f $name > /dev/null 2>&1; docker network rm $name > /dev/null 2>&1' EXIT
  docker network create "$name" > /dev/null
  docker run -d --name "$name" --network "$name" -e MYSQL_ROOT_PASSWORD=root-local -e MYSQL_DATABASE=fleetdispatch -e MYSQL_USER=fleetdispatch \
    -e MYSQL_PASSWORD=fd-local-password "$2" > /dev/null
  cli=mysql; case $2 in mariadb*) cli=mariadb;; esac
  for _ in $(seq 1 90); do docker exec "$name" $cli -h 127.0.0.1 -ufleetdispatch -pfd-local-password fleetdispatch -e 'SELECT 1' > /dev/null 2>&1 && break; sleep 1; done
  docker exec "$name" $cli -uroot -proot-local -e "REVOKE ALL PRIVILEGES ON fleetdispatch.* FROM 'fleetdispatch'@'%'; GRANT $LEAST ON fleetdispatch.* TO 'fleetdispatch'@'%'; \
    CREATE DATABASE fd_install CHARACTER SET utf8mb4; GRANT $LEAST ON fd_install.* TO 'fleetdispatch'@'%'; CREATE DATABASE fd_migrate CHARACTER SET utf8mb4; GRANT ALL PRIVILEGES ON fd_migrate.* TO 'fleetdispatch'@'%'; \
    CREATE USER 'fd_dml'@'%' IDENTIFIED BY 'fd-local-password'; GRANT SELECT, INSERT, UPDATE, DELETE ON fd_migrate.* TO 'fd_dml'@'%'; FLUSH PRIVILEGES;"
  # 舊版本的程式（從 git 歷史取出）：1.1.0、1.2.0 實際建立的資料庫再升級
  old=$(mktemp -d); for v in 1.1.0:80390de 1.2.0:2fed481; do mkdir "$old/${v%%:*}"; git archive "${v##*:}" php | tar -x -C "$old/${v%%:*}"; done
  php_run "$1" mysql -v "$old:/old:ro" -e FD_OLD_RELEASES=/old --network "$name" -e "FD_DB=$name"
)

run() {
  case $1 in
    node) run_node ;;
    cloudflare) run_cloudflare ;;
    php-sqlite) run_php_sqlite "${2:-8.4}" ;;
    php-mysql) run_php_mysql "${2:-8.4}" "${3:-mariadb:10.6}" ;;
    *) sed -n '2,13p' "$0"; exit 2 ;;
  esac
}

case ${1:-} in
  __inner) php_inner "$2"; exit ;;
  __run) shift; run "$@"; exit ;;
esac
if [ "${1:-}" = quick ]; then
  pids=
  for target in node cloudflare 'php-sqlite 8.4' 'php-mysql 8.4 mariadb:10.6' 'php-mysql 8.1 mysql:8.0'; do
    # shellcheck disable=SC2086
    bash "$ROOT/scripts/test-local.sh" $target & pids="$pids $!"
  done
  failed=0
  for pid in $pids; do wait "$pid" || failed=1; done
  exit $failed
fi
failed=0
for round in $(seq 1 "${FD_ROUNDS:-1}"); do
  if [ "${1:-}" = all ]; then set -- 'node' 'cloudflare' 'php-sqlite 8.4' 'php-mysql 8.4 mariadb:10.6' 'php-mysql 8.1 mysql:8.0'; else [ "$round" = 1 ] && set -- "$*"; fi
  for target in "$@"; do
    log=$(mktemp)
    # 另開一個程序執行：放在 if 條件裡的函式不受 set -e 保護，中間的失敗會被吃掉
    # shellcheck disable=SC2086
    if bash "$ROOT/scripts/test-local.sh" __run $target > "$log" 2>&1; then result=PASS; else result=FAIL; failed=1; fi
    pass=$(sed -nE 's/^[^ ]+ pass ([0-9]+)$/\1/p' "$log" | awk '{s+=$1} END {print s+0}'); fail=$(sed -nE 's/^[^ ]+ fail ([0-9]+)$/\1/p' "$log" | awk '{s+=$1} END {print s+0}')
    skip=$(sed -nE 's/^[^ ]+ skipped ([0-9]+)$/\1/p' "$log" | awk '{s+=$1} END {print s+0}')
    echo "$(date -u +%FT%TZ) 第 $round 輪 $target：$result（通過 $pass、失敗 $fail、略過 $skip）"
    if [ $result = FAIL ]; then cat "$log"; fi
    rm -f "$log"
  done
done
exit $failed

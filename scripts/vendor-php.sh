#!/usr/bin/env bash
# 依 php/composer.lock 重新產生 php/vendor（需要 Composer）。架設時不需要執行：php/vendor 已經提交在 repo 裡。
#   scripts/vendor-php.sh           重新安裝鎖定的版本
#   scripts/vendor-php.sh --check   只檢查提交的檔案與鎖定的版本一致，並查詢已知的安全公告
# 更新套件：修改 php/composer.json 的版本，在 php/ 執行 composer update --no-install 之後再執行這個程式。
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
cp php/composer.json php/composer.lock "$tmp/"
(cd "$tmp" && COMPOSER_ALLOW_SUPERUSER=1 composer install --no-dev --no-interaction --no-plugins --no-scripts --quiet)
cp php/src/.htaccess "$tmp/vendor/.htaccess"
if [ "${1:-}" = --check ]; then
  # Composer 自己產生的檔案會隨 Composer 的版本不同，只比對套件本身
  diff -r --exclude composer --exclude autoload.php "$tmp/vendor" php/vendor && echo "php/vendor 與 composer.lock 一致。"
  (cd "$tmp" && COMPOSER_ALLOW_SUPERUSER=1 composer audit --locked)
else
  rm -rf php/vendor
  mv "$tmp/vendor" php/vendor
  echo "已產生 php/vendor"
fi

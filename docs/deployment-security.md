# 部署安全（1.3.0）

三種部署方式共同的連線、權限與機密設定。架設步驟見 [`setup-cloudflare.md`](setup-cloudflare.md)、[`setup-docker.md`](setup-docker.md)、[`setup-php-mysql.md`](setup-php-mysql.md)。

原則：**連線從哪裡來都不算授權。** 每一個請求都要有有效的登入，內部網路、VPN 與反向代理後面也一樣（[`authorization.md`](authorization.md)）；防火牆與網路隔離仍然要保留，兩者互相補強。

## 1. HTTPS

- App 對外的網址只接受 HTTPS，並由系統檢查憑證；區域網路的 `http://` 要使用者確認才會連線。
- 用 `http://` 開啟網頁管理時，「主機健康」會顯示 **目前的連線沒有加密**，內部網路的位址也一樣（只有在主機上以 `localhost` 開啟時不顯示）。
- 確認 HTTPS 正常之後，建議設定**只接受 HTTPS**：沒有加密的請求一律回 `403 https_required`，網頁管理只顯示改用 HTTPS 的說明；只有連線資訊（`GET /api/v1/info`，沒有車隊資料）除外。預設關閉，不影響現有的部署。

| 部署方式 | 設定 |
| --- | --- |
| Cloudflare Workers | `wrangler.toml` 的 `[vars]` 加上 `FD_REQUIRE_HTTPS = "1"`；也可以在 SSL/TLS › Edge Certificates 開啟 **Always Use HTTPS** |
| Docker | `compose.yaml` 的 `FD_REQUIRE_HTTPS: "1"`（Caddy 範例已經開啟） |
| PHP | `config.php` 的 `'require_https' => true`（`1`、`'1'` 也可以） |

- 開啟後登入不了：反向代理沒有送出 `X-Forwarded-Proto: https`（§2）。先改回關閉，修正代理後再開啟。
- 這個設定擋下請求時，權杖可能已經以沒有加密的方式送出過。曾經用 `http://` 連線的裝置，改用 HTTPS 後建議解除配對再重新配對。
- 憑證使用公開的憑證機構（Let's Encrypt、Cloudflare、主機商），不要用自簽憑證或要求使用者略過警告；自動更新要能正常執行，並在到期前確認。
- TLS 由反向代理、主機商或 Cloudflare 處理，請停用 TLS 1.1 以下的版本。

## 2. 反向代理與來源 IP

- 反向代理要送出 `X-Forwarded-Proto` 與 `X-Forwarded-For`，並且**覆寫**用戶端自己送來的 `X-Forwarded-Proto`（Caddy 預設如此；nginx 用 `proxy_set_header X-Forwarded-Proto $scheme;`）。
- `FD_TRUST_PROXY`（PHP 是 `trust_proxy`）設為自己控制的代理層數，不多也不少：太少時所有裝置被當成同一個來源，一個人輸入錯誤太多次會擋住所有人（「主機健康」會提醒）；太多時用戶端可以假造來源，避開輸入錯誤的次數限制。
- 主機程式的連接埠只開放給反向代理：Docker 用 `"127.0.0.1:8080:8080"`，或只用內部網路的 `expose`；防火牆只開放 443（以及申請憑證需要的 80）。
- Cloudflare Workers 的來源 IP 由平台提供，不需要設定。

## 3. 最小權限

| 部署方式 | 程式的身分與權限 |
| --- | --- |
| Docker | 一般使用者 `node`；`compose.yaml` 設定唯讀的檔案系統、移除所有 Linux capabilities、不能提升權限，只能寫入 `/data` |
| Cloudflare Workers | 只綁定自己的 D1 資料庫（`DB`），沒有帳號的其他權限。部署用的 API Token 只給 *Workers Scripts：Edit* 與 *D1：Edit*，限定這個帳號 |
| PHP＋MySQL | 專用的資料庫帳號，只能存取這個資料庫，權限是 `SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX`；不使用 `root`，不給 `GRANT OPTION`、`FILE`、`SUPER` |
| PHP＋SQLite | 資料庫資料夾不在網站可以下載的位置，只有執行 PHP 的帳號能讀寫 |

- 升級完成後可以再收回 `CREATE, ALTER, INDEX`；下次升級前先加回來（升級預檢會提醒，[`migration.md`](migration.md)）。
- 每一台主機各自使用自己的資料庫、帳號與設定碼，不與其他服務共用。

## 4. 機密設定

| 機密 | 放在哪裡 |
| --- | --- |
| 設定碼 | Workers：`wrangler secret put FD_SETUP_TOKEN`。Docker：`FD_SETUP_TOKEN`，或以 `FD_SETUP_TOKEN_FILE` 指定檔案（例如 Docker secrets）。PHP：`config.php` |
| 資料庫密碼 | `config.php`（權限 `600`，不能從網站下載） |
| 部署用的 API Token | 自己的電腦或 CI 的機密設定 |

- `FD_SETUP_TOKEN` 與 `FD_SETUP_TOKEN_FILE` 只能設定一個，兩個都有時主機不會啟動。範例檔裡的說明文字不會被當成設定碼。
- 不要提交到版本控制，也不要貼在聊天或問題回報。`.gitignore` 已排除 `config.php`、`.dev.vars` 與資料庫。
- 設定碼只有在沒有可以使用的管理員時才有效，但仍然要保密；外洩時換一組新的。
- 配對碼、登入權杖與恢復碼只存雜湊。**驗證器的密鑰必須可以計算驗證碼，所以存在資料庫中**：資料庫與備份檔都要當成機密保管（[`two-step.md`](two-step.md)）。
- 日誌只有方法、路徑、狀態與耗時，沒有標頭、權杖、密碼與請求的內容。反向代理的日誌也不要記錄 `Authorization` 與 `Cookie`。

Docker secrets 的寫法：

```yaml
services:
  fleetdispatch:
    environment:
      FD_SETUP_TOKEN_FILE: /run/secrets/fd_setup_token
    secrets:
      - fd_setup_token
secrets:
  fd_setup_token:
    file: ./setup-token.txt   # 至少 16 個字元；權限 600，容器內的使用者（UID 1000）要能讀取
```

## 5. 備份

- SQLite（Docker 與 PHP）的資料庫、`-wal`、`-shm`、升級前的備份與 Docker 的 `backups/` 只有執行主機的帳號可以讀寫（檔案 `0600`、資料夾 `0700`）；以前建立的檔案在主機啟動時（PHP 是第一個請求）收緊。
  要以其他帳號複製備份時，用 `docker compose cp`、`sudo`，或以執行主機的帳號操作，不要放寬權限。
- 不能修改權限時（檔案的擁有者不同、網路磁碟或 exFAT 等檔案系統），日誌會顯示「不能限制…的權限」，主機照常執行：請把擁有者改成執行主機的帳號，或在主機與 NAS 的設定限制這個資料夾。
- 備份檔包含駕駛人的個資與登入資料：加密保存，不要放在公開的空間，只給需要還原的人。
- Docker 的維護指令（備份、還原、撤銷所有管理員）會留下稽核紀錄。以 `mysqldump`、`wrangler d1 export` 或主機商的功能備份時，主機看不到，請在自己的維護紀錄記下時間與人員。
- 定期在另一台主機試著還原一次。

## 6. 檢查清單

- [ ] 「主機健康」沒有連線、反向代理與兩步驟驗證的提醒
- [ ] 已經設定只接受 HTTPS
- [ ] 主機程式與資料庫的連接埠不能從外部直接連線
- [ ] 資料庫帳號只有這個資料庫的必要權限
- [ ] 設定碼、資料庫密碼與備份檔不在版本控制與公開的資料夾
- [ ] 至少兩位管理員，並啟用兩步驟驗證
- [ ] 不再使用的裝置與網頁登入都已撤銷

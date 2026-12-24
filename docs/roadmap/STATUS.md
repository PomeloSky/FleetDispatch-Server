# 主機開發進度

計畫見 [PLAN.md](PLAN.md)，與 App 的約定見 [CONTRACT.md](CONTRACT.md)。實作 SHA 以 `git log` 為準；這裡記每一項的現況與證據。

- 分支：`feat/server-1.3`，基底 `origin/main` 2fed481（1.2.0）。`origin/feat/server-management-next` 0578b06 已由 PR #1 合併，沒有遺漏的變更。

## 1.3

| ID | 狀態 | 說明 |
| --- | --- | --- |
| P0-09 | PASS | 見下方「P0-09」 |
| E01 | PASS | `GET /admin/health`、主機設定 › 主機健康。實作 `core/src/host-admin.ts`、`php/src/HostAdmin.php`、`web/admin.js`；測試 `conformance/host-admin-suite.mjs`、`scripts/check-admin-host.mjs`。待獨立審查 |
| E02 | PASS | 選填標頭 `X-FleetDispatch-Client`、裝置的同步與寫入時間、相容性；沒有回報的舊版 App 明示「未知版本」。實作 `core/src/client-info.ts`、`php/src/ClientInfo.php`。待獨立審查；App 尚未送出這個標頭（App 側的工作） |
| E04 | PASS | `/admin/totp…`、主機設定 › 兩步驟驗證，說明 [`../two-step.md`](../two-step.md)。套件 otpauth 9.6.0、spomky-labs/otphp 11.6.0、qrcode-generator 2.0.4（主機執行的套件 `npm audit --omit=dev`、`composer audit` 沒有已知問題；開發工具 wrangler 4.151.1 的相依套件有 5 項已知問題，已更新到 4.177.0，`npm audit` 為 0）。測試：啟用確認、恢復碼、停用、重放、次數、並行嘗試、逾時、救援、舊用戶端。待獨立審查；以實體手機掃描 QR Code：NOT RUN |
| E05 | PASS | `/admin/web-sessions`、主機設定 › 網頁登入。測試含 App 配對不受影響、CSRF、撤銷後立即 401、瀏覽器實測。待獨立審查 |
| E06 | PASS | `/admin/audit` 的篩選與 `outcome`、`/admin/audit/export`、稽核紀錄頁的篩選與匯出。待獨立審查 |
| E09 | PASS | 三種部署的升級預檢（只讀取）；資料庫比程式新時拒絕執行（[`../migration.md`](../migration.md)）。測試 `deployment-local.test.mjs`、`migration-d1.test.mjs`。待獨立審查 |
| E11 | PASS | 手機寬度的表格改成卡片、觸控目標至少 44px、輸入時不放大、導覽捲動到目前的項目、「跳到內容」、對話框適應螢幕鍵盤與橫向。測試 `scripts/check-admin-responsive.mjs`：320、390、844×390、820、1280 各 22 個畫面。待獨立審查；實體手機與平板：NOT RUN |
| ZT01 | PASS | 到期、閒置、撤銷、降級、改綁定都在下一個請求生效；權杖只存雜湊；重新配對產生新的身分。測試 `authorization-suite.mjs`、`web-session-suite.mjs`、`web-session-local.test.mjs`。待獨立審查 |
| ZT02 | PASS | 裝置 ID 不能當作身分證明（逐一端點測試）；裝置的狀態、版本與活動見 E02、E05；撤銷裝置時它建立的配對碼一併失效。待獨立審查 |
| ZT03 | PASS | 與 E04 同一批；敏感操作 15 分鐘內要驗證過。Passkey 只做評估（[`../two-step.md`](../two-step.md) §8）。待獨立審查 |
| ZT04 | PASS | 35 組端點與方法的角色、物件與欄位規則（[`../authorization.md`](../authorization.md)）；預設拒絕的路由表；`routes.test.mjs` 檢查三邊一致；`authorization-suite.mjs` 逐一負向測試。待獨立審查 |
| ZT07 | PASS | 主機健康的連線與反向代理提醒、可選的只接受 HTTPS；內部網路不視為已授權（[`../deployment-security.md`](../deployment-security.md) §1–§2）。待獨立審查 |
| ZT10 | PASS | 登入、配對、撤銷、權限變更、匯出、檢視個資、被拒絕的請求、升級、Docker 的備份與還原都有紀錄。`mysqldump` 與 `wrangler d1 export` 在主機之外執行，主機無法記錄（文件已說明）。待獨立審查 |
| ZT13 | PASS | 容器唯讀、無 capabilities、不能提升權限；MySQL 以最小權限執行整套測試；設定碼的檔案；CI 只有讀取權限（[`../deployment-security.md`](../deployment-security.md) §3–§4）。待獨立審查 |

**下一步**：獨立審查、收尾。測試指令：`scripts/test-local.sh quick`、`scripts/check-ui.sh`。

## 環境

Node 24.24.0、npm ci（package-lock.json）、Docker 29.10.2、Playwright 1.63.0（官方映像檔）；PHP 8.4.29 與 8.1.34（官方映像檔加 pdo_mysql）、MariaDB 10.6、MySQL 8.0、Wrangler 4.151.1 本機 D1。

## P0-09：PHP 8.4＋SQLite 的偶發失敗

- 43664860046（push，0578b06）：只有「PHP 8.4＋SQLite」的相容性測試失敗，其他四種組合通過。43704588435（pull_request，同一個 0578b06）：五種全部通過。
- **原因是測試，不是主機**：`conformance/admin-suite.mjs` 以 `/0912|0987|A123/` 檢查稽核摘要沒有電話與證號，但摘要本來就含駕駛人的隨機 UUID；那一次的 UUID 是 `AE6A71BB-0987-4437-…`，剛好含有 `0987`。
  與 PHP 版本、SQLite、時間、順序、測試隔離都無關，五種組合都可能遇到。
- 重現：把測試的駕駛人 UUID 固定成那一次的值，舊的檢查必定失敗（實際執行：失敗）；改成比對完整的電話、證號與備註後通過。固定的 UUID 留在測試裡當回歸案例。
- 修改前先在本機以獨立的暫存資料庫連跑五輪，每輪通過 72、失敗 0（略過的 3 項是只在 Node 執行的變體），表示失敗只跟隨機值有關。

| 輪次（修改前，PHP 8.4.29＋SQLite） | 通過 | 失敗 |
| --- | --- | --- |
| 1、2、3、4、5 | 各 72 | 0 |

## 測試紀錄

| 日期 | 範圍 | 結果 |
| --- | --- | --- |
| 2026-12-24 | 基準 2fed481，`scripts/test-local.sh` 五種組合 | node 63、cloudflare 59、php-sqlite 72、php-mysql 8.4／MariaDB 10.6 69、php-mysql 8.1／MySQL 8.0 69，全部通過、0 失敗 |
| 2026-12-25 | 資料表版本 4、E01、E02（Node 24.24.0） | node 67、cloudflare 61、php-sqlite 76、php-mysql 8.4／MariaDB 10.6 73、php-mysql 8.1／MySQL 8.0 73，0 失敗；瀏覽器 check-admin-ui 53 項、check-admin-host 11 項通過 |
| 2026-12-25 | E05、E06 | node 69、cloudflare 63、php-sqlite 78、php-mysql 8.4／MariaDB 10.6 75、php-mysql 8.1／MySQL 8.0 75，0 失敗；瀏覽器 53＋18 項通過 |
| 2026-12-25 | ZT04 授權清單與負向測試 | node 77、cloudflare 70、php-sqlite 85、php-mysql 8.4／MariaDB 10.6 82、php-mysql 8.1／MySQL 8.0 82，0 失敗；瀏覽器 53＋18 項通過 |
| 2026-12-25 | 升級時的並行請求、裝置活動寫入失敗、稽核摘要比對 | node 79、cloudflare 70、php-sqlite 87、php-mysql 8.4／MariaDB 10.6 83、php-mysql 8.1／MySQL 8.0 83，0 失敗 |
| 2026-12-25 | E04、ZT03 | node 85、cloudflare 75、php-sqlite 94、php-mysql 8.4／MariaDB 10.6 88、php-mysql 8.1／MySQL 8.0 88，0 失敗；瀏覽器 53＋18＋23 項通過 |
| 2026-12-25 | E09、ZT07、ZT10、ZT13 | node 91、cloudflare 76、php-sqlite 98、php-mysql 8.4／MariaDB 10.6 92、php-mysql 8.1／MySQL 8.0 92，0 失敗（MySQL、MariaDB 以文件的最小權限執行）；Docker 映像檔建置、以 `compose.yaml` 的限制啟動、備份與預檢；Caddy 範例以本機憑證經 HTTPS 連線、HTTP 被拒絕 |
| 2026-12-25 | 驗證器登記、封存狀態、開發工具更新 | node 92、cloudflare 76、php-sqlite 99、php-mysql 8.4／MariaDB 10.6 92、php-mysql 8.1／MySQL 8.0 92，0 失敗 |
| 2026-12-25 | E11 | 瀏覽器 53＋18＋23＋37 項通過（Chromium；手機與平板是模擬的視窗與觸控） |

基準與 P0-09 的本機測試是以 Node 22.24.0 執行主機與測試程式（之後 `scripts/test-local.sh` 會檢查，低於 24 就停止）；同一份程式在 Actions 51620637212 以 Node 24 跑過，五種組合全部通過。

略過的項目是「只在另一種部署執行」的變體（例如 PHP 組合略過 Node 的升級測試），各自在對應的組合執行。

## 資料表版本 4 的遷移

| 情境 | Docker／Node | PHP＋SQLite | MariaDB 10.6 | MySQL 8.0 | Cloudflare D1 |
| --- | --- | --- | --- | --- | --- |
| 空的資料庫 | PASS | PASS | PASS | PASS | PASS |
| 1.2.0 → 1.3.0（資料、登入、稽核、歷史不變） | PASS | PASS | PASS | PASS | NOT RUN |
| 升級中斷後重新啟動、再次啟動 | PASS | PASS | PASS | PASS | NOT RUN |
| 升級時同時進來的 24 個請求（三輪） | PASS（六個執行環境） | PASS | PASS | PASS | NOT RUN（共用程式同左） |
| 1.1.0 → 1.3.0（跳版） | PASS | PASS | NOT RUN | NOT RUN | NOT RUN |

## 審查紀錄

（每批的獨立審查結果）

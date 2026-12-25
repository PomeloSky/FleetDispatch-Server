# 資料表版本與升級

主機的資料表有版本（`fd_meta` 的 `schema`，`GET /api/v1/info` 的 `schemaVersion`）。新版本的主機在**第一次收到請求時**自動把資料表升級到目前版本；每一步都可以重複執行（中途失敗後重新啟動會再試），完成後才更新版本。新安裝直接建立最新的資料表。

| 版本 | 主機 | 內容 |
| --- | --- | --- |
| 1 | 1.0.0–1.1.x | 初版 |
| 2 | 1.2.0 | `fd_records.revision`（每筆資料的版本；既有資料從 1 開始）、`fd_record_history`（修改前後歷史，含 `outcome` 套用結果）、`fd_processed_events`（已處理事件，冪等）；清除 1.0–1.1 稽核紀錄中駕駛人的摘要（個資）；`fd_meta` 的 `guard`（多筆不可分割寫入用） |
| 3 | 1.2.0 | `fd_devices.web_session`、`session_until`（網頁管理以 HttpOnly Cookie 登入的種類與期限，[`protocol.md`](protocol.md) §13.1）；1.0–1.1 網頁管理存在瀏覽器的權杖（`platform` 是 `web`）最多再用 30 天、不再延長（期間內開啟網頁管理會自動換成 Cookie）；MySQL 的 `fd_record_history.changed_fields` 改為 `MEDIUMTEXT`（欄位很多的內容超過 TEXT 的 64 KB） |
| 4 | 1.3.0 | `fd_devices` 的 `client_version`、`client_os`、`last_sync_at`、`last_write_at`（裝置活動；既有的裝置是未知）；`fd_audit.outcome`（操作的結果；既有的紀錄都是 `ok`）與時間索引；`fd_totp`、`fd_recovery_codes`（兩步驟驗證）。只新增欄位與資料表，不改既有的資料 |

## 升級預檢（1.3.0）

**下載新版本之後、啟動之前**，以新版本的程式檢查現有的資料庫：列出目前與升級後的版本、會執行的遷移、資料筆數、備份方式，以及要先處理的項目。只讀取，不修改任何資料，主機執行中也可以使用。

| 實作 | 指令 |
| --- | --- |
| Docker | `docker compose build`，再 `docker compose run --rm --no-deps fleetdispatch node docker/src/admin-tools.ts precheck`（使用 Caddy 範例時，兩個指令都加上 `-f docker/examples/compose.caddy.yaml`） |
| Cloudflare D1 | `npm run cf:precheck`（以 `wrangler` 查詢正式的資料庫；本機的資料庫加上 `-- --local`） |
| PHP | 把新版本放在另一個資料夾，再 `php <新版本>/bin/upgrade-check.php <目前的>/config.php`。沒有 SSH 時，可以在主機控制台的「排程工作（Cron Jobs）」執行一次這個指令，結果會寄到信箱 |

加上 `--json` 輸出 JSON。結束代碼：`0` 可以升級、`2` 有不能升級的項目、`1` 無法檢查。

- **不能升級**：資料庫是較新的程式建立的、版本無法辨識、資料夾不能寫入、空間不夠備份。
- **請先確認**：需要自己備份（MySQL、D1）、資料庫帳號沒有升級需要的權限、資料庫版本太舊、有損壞的資料、**找不到資料**（全新安裝時正常；不是全新安裝時，表示檢查的不是原本的資料庫或資料卷）。

資料庫是較新的程式建立的時候，主機也會拒絕執行（`500`，訊息說明原因），不會寫入。

從 1.1.x 升級時依序執行 1 → 2 → 3 → 4，從 1.2.0 升級時只執行 3 → 4。

## 升級前備份

| 實作 | 自動備份 | 建議 |
| --- | --- | --- |
| Docker／Node | 有：資料庫是舊版本時，啟動時先以 `VACUUM INTO` 複製一份 `fleetdispatch.sqlite.before-v4-<時間>.bak`（同一個資料夾；檔名是升級後的版本） | 另外保留 volume 的快照 |
| PHP＋SQLite | 有：遷移前以 `VACUUM INTO` 複製 `<資料庫檔>.before-v4-<時間>.bak`（同一個資料夾，已禁止從網站存取） | — |
| PHP＋MySQL | 沒有（無法從 PHP 安全地備份整個資料庫） | **升級前**以 `mysqldump --single-transaction <資料庫> > backup.sql` 或主機商的備份功能備份 |
| Cloudflare D1 | 沒有 | 部署前 `wrangler d1 export fleetdispatch --remote --output backup.sql`；D1 也有 Time Travel 可回到過去的時間點 |

## 遷移的細節

- **Docker／Node、Cloudflare D1**（`core/src/db.ts` 的 `Repo.migrate`）：版本 1 → 2 的敘述（補 `revision` 欄位、建立新資料表、既有資料的版本設為 1、清除駕駛人的稽核摘要、更新版本）在同一個 batch（交易）中執行；欄位已存在時略過。
  版本 2 → 3（補 `fd_devices` 的兩個欄位、縮短 1.1 網頁權杖的期限、更新版本）也是同一個 batch。
- **PHP＋SQLite**（`php/src/Db.php`）：同上，整步在 `BEGIN IMMEDIATE` 的交易中。
- **PHP＋MySQL**：MySQL 的 DDL 會自動提交，所以以 `GET_LOCK('fleetdispatch_migrate')` 避免兩個請求同時遷移，並逐項檢查（欄位是否已存在、`CREATE TABLE IF NOT EXISTS`），最後才更新版本；中途失敗時下一個請求會從未完成的項目繼續。
- 資料表已經手動匯入（帳號沒有建表權限）：請先匯入新版的 `php/schema/mysql.sql` 中 1.2.0 的兩個資料表，並以
  `ALTER TABLE fd_records ADD COLUMN revision BIGINT NOT NULL DEFAULT 0` 與
  `ALTER TABLE fd_devices ADD COLUMN web_session VARCHAR(16) NULL, ADD COLUMN session_until BIGINT NULL` 補欄位，主機會把版本更新為 3。
  1.3.0 另外需要 `fd_totp`、`fd_recovery_codes` 兩個資料表，以及 `mysql.sql` 中 `fd_devices`、`fd_audit` 新增的欄位與索引，補齊後主機會把版本更新為 4。
- 手動匯入、還沒有版本紀錄的資料表（主機第一次啟動前以 phpMyAdmin 匯入結構檔）：主機依實際的欄位與資料表判斷版本
  （1.1 的結構檔視為 1、1.2.0 的結構檔視為 3、1.3.0 視為 4），只補缺少的部分。

## 降版

不支援；1.3.0 起，主機遇到較新的資料表會拒絕執行。1.3.0 的資料表換回 1.2.0 的程式時（1.2.0 沒有這項檢查），1.2.0 仍可讀寫（只多了它不使用的欄位與資料表），但不會更新裝置活動與稽核的結果，**也不檢查兩步驟驗證與只接受 HTTPS 的設定**：啟用過兩步驟驗證時，換回 1.2.0 後只要配對碼就能登入。請還原升級前的備份，並儘快再升級。
升級到 1.2.0 後若要回到 1.1.x，請還原升級前的備份（1.1.x 讀得到 1.2.0 的資料表，但不會更新 `revision`、不寫歷史；之後再升級時版本不會再遷移，`revision` 會與實際的修改次數不符）。
不還原備份而直接換回 1.1.x 的程式時，1.2.0 的網頁登入（權杖只在 Cookie）在 1.1.x 不能使用，網頁管理要重新登入；App 不受影響。

還原備份（任何版本）會讓備份之後解除配對的裝置、用掉的配對碼回到備份當時的狀態：還原後請在「裝置」檢查並解除不該存在的配對，刪除還沒使用的配對碼
（[`security-review.md`](security-review.md) §3）。

## 測試

- `conformance/migration-node.test.mjs`：以 1.1.0 的資料表建立 Docker／Node 版的資料庫，啟動目前版本：自動備份、資料不變、既有資料的版本是 1、駕駛人的稽核摘要被清除（其他摘要不變）、
  1.1 網頁權杖的期限縮短為 30 天（App 的不變）、新的寫入留下歷史；再次啟動不重複遷移與備份。
- `conformance/migration-v3-local.test.mjs`（Docker／Node、PHP＋SQLite）：1.2.0 的資料庫升級到目前版本：先備份、資料與稽核不變、裝置的版本是未知；升級中斷（部分欄位已存在）後重新啟動會完成；再次啟動不重複。
- `conformance/deployment-local.test.mjs`（Docker／Node、PHP＋SQLite、PHP＋MySQL）：升級預檢不寫入任何資料、列出每一步與未完成的升級；較新的資料庫拒絕執行。
- `conformance/migration-d1.test.mjs`（Cloudflare D1，wrangler 本機模式）：1.2.0 的資料庫先預檢，再升級到目前版本，資料、登入與稽核不變。
- `conformance/upgrade-mysql-local.test.mjs`（PHP＋MySQL、MariaDB）：以 1.1.0 與 1.2.0 當時的程式建立主機、配對與寫入，再換成目前版本：資料、配對、稽核與歷史都保留，可以繼續同步；
  另以只有 `SELECT, INSERT, UPDATE, DELETE` 的帳號確認訊息說明缺少的權限，手動補齊後能繼續。由 `scripts/test-local.sh php-mysql` 執行。
- `conformance/migration-php.test.mjs`：PHP＋SQLite 版的相同測試（需要 `php` 與 `pdo_sqlite`）。
- Cloudflare D1：以 `wrangler d1 execute --local` 建立 1.1.0 的資料表與資料，再以 `wrangler dev --local` 啟動確認（2026-11-06 手動驗證：版本 1 → 2、既有資料 `revision = 1`、歷史資料表已建立）。
- MySQL：需要有 MySQL 的環境（CI）執行 `conformance/` 的測試。

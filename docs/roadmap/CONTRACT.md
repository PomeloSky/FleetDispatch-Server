# App 與主機的約定（1.3）

跨 repo 的 API 約定。正式規格是 [`../protocol.md`](../protocol.md)；這裡只記 1.3 的變動、相容性與測試夾具。
App 側是否已使用、是否整合成功，以 App repo 的紀錄為準；沒有實際以 App 連線測過的項目，這裡不標示整合成功。

## 已有、App 可以直接使用的能力（1.2.0）

| 需要 | 主機的能力 | 判斷方式 |
| --- | --- | --- |
| 區分「主機已確認」「衝突」「失敗」 | `POST /events` 每筆結果的 `status`：`applied`、`ignored`、`rejected`、`conflict`，以及 `revision` | 只有收到這個事件的 `applied`（含重送時的 `duplicate: true`）才是主機已確認 |
| 回應遺失後重送 | 同一台裝置的事件 ID 冪等，保留 30 天 | `info.features` 含 `idempotency` |
| 每筆車趟的同步狀態 | `GET /snapshot` 的 `revisions`、`GET /changes` 的 `revision` | `info.features` 含 `revision` |

## 1.3 的變動

| 項目 | 約定 | 舊 App | 舊主機 |
| --- | --- | --- | --- |
| 回報 App 版本 | 每個請求帶 `X-FleetDispatch-Client: app/8.2.0+21; ios/19.1`（[`protocol.md`](../protocol.md) §3.6） | 不帶：顯示「未知版本」 | 1.2 以前忽略這個標頭，可以一律送出 |
| 裝置活動 | `GET /admin/devices` 多了 `client`、`compatibility`、`lastSyncAt`、`lastWriteAt` | 忽略不認得的欄位 | 沒有這些欄位時顯示未知 |
| 主機健康 | `GET /admin/health`（§7.9）；`info.features` 含 `health` 時才顯示入口 | 不使用 | `404`，隱藏入口 |
| 網頁工作階段 | `GET /admin/web-sessions`、`DELETE …/{id}`、`POST …/revoke-others`（§7.10）；`features` 含 `webSessions` | 不使用 | `404`，隱藏入口 |
| 稽核紀錄的篩選與結果 | `GET /admin/audit` 的新參數與 `outcome`、`GET /admin/audit/export`（§7.11）；`features` 含 `auditFilter`。失敗的登入 `deviceId`、`entityId` 是空字串 | 不帶參數時與之前相同，多了 `outcome` 與失敗的紀錄 | 忽略新參數（不會篩選），所以沒有宣告時不要顯示篩選 |

測試夾具（標頭 → 主機記錄的內容）：`app/8.2.0+21; ios/19.1` → `8.2.0+21`、`ios 19.1`、`current`；`app/8.0.0+19; android/16` → `limited`；
`app/7.4+12` → `unsupported`；沒有標頭、`app/8`、`FleetDispatch 8.2` → `null`、`unknown`。

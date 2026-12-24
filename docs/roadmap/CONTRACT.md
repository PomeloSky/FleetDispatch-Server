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

（各項完成時填入）

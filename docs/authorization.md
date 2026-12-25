# 授權規則一覽

主機的每一個 API 端點、誰可以使用、能看到與修改哪些資料和欄位。三種主機（Cloudflare、Docker／Node、PHP）的規則相同。
完整的請求與回應格式見 [`protocol.md`](protocol.md)。

## 1. 原則

- **預設拒絕**：端點、方法與角色集中在一張路由表（`core/src/handler.ts` 與 `php/src/Api.php` 的 `ROUTES`）。沒有列出的路徑回 `404`，
  沒有列出的方法回 `405`，角色不符回 `403`；新的端點沒有寫明角色就無法使用。
- **每一個請求都重新檢查**：權杖、是否撤銷、到期時間、角色與綁定的駕駛人每次都從資料庫讀取。撤銷、降級、改綁定之後的下一個請求就生效，
  不需要等權杖到期。
- **身分來自權杖**，不是裝置 ID、來源 IP 或網路位置。裝置 ID 只是識別碼；在區域網路或 VPN 內也一樣要權杖。
- **主機決定**：網頁與 App 隱藏按鈕只是操作上的方便，拒絕由主機執行。

角色：`admin` 管理員、`driver` 駕駛、`viewer` 檢視者（[`protocol.md`](protocol.md) §2）。

## 2. 端點

「已配對」是任何有效的權杖或網頁登入，內容再依 §3、§4 過濾。網頁登入（Cookie）的非 GET 請求另外需要 CSRF 權杖（[`protocol.md`](protocol.md) §13.1）。

| 端點 | 可以使用 | 資料範圍與欄位 |
| --- | --- | --- |
| `GET info` | 公開 | 產品、版本、主機名稱、能力；不含管理網址、裝置或業務資料 |
| `POST pair` | 公開 | 需要有效的配對碼或設定碼；同一來源 15 分鐘最多失敗 10 次 |
| `POST web/login` | 公開 | 需要管理員的配對碼或設定碼；失敗次數與 `pair` 合計 |
| `POST web/upgrade` | 公開 | 需要 1.1 以前的網頁權杖；換成 Cookie，舊權杖失效 |
| `GET session` | 已配對 | 只有自己這台裝置 |
| `POST unpair` | 已配對 | 只能解除自己；最後一位可以使用的管理員不能解除 |
| `GET snapshot` | 已配對 | §3 的讀取範圍、§4 的欄位遮蔽 |
| `GET changes` | 已配對 | 同上；範圍外的刪除紀錄也不透露 |
| `POST events` | 已配對 | 逐筆檢查 §3 的寫入規則，不允許的事件回 `rejected` 與原因 |
| `GET locations` | 已配對 | 駕駛只有自己的車趟；管理員與檢視者全部 |
| `POST locations` | 管理員、駕駛 | 進行中、而且在自己範圍內的車趟 |
| `GET admin/devices` | 管理員 | 裝置、角色、綁定、版本與活動；不含權杖 |
| `PATCH admin/devices/{id}` | 管理員 | 只有 `role`、`driverBinding`；不能讓最後一位管理員降級 |
| `DELETE admin/devices/{id}` | 管理員 | 撤銷一台裝置；不能撤銷最後一位管理員 |
| `GET admin/pairing-codes` | 管理員 | 還沒有使用的配對碼的說明；不含配對碼本身 |
| `POST admin/pairing-codes` | 管理員 | 配對碼只在這個回應出現一次，主機只存雜湊 |
| `DELETE admin/pairing-codes/{id}` | 管理員 | 還沒有使用的配對碼 |
| `PATCH admin/server` | 管理員 | 只有主機名稱 |
| `GET admin/audit` | 管理員 | 稽核紀錄；沒有修改或刪除的端點 |
| `GET admin/audit/export` | 管理員 | CSV；只列固定的摘要欄位，匯出本身也留下紀錄 |
| `GET admin/history` | 管理員 | 修改前後歷史；駕駛人個資預設遮蔽，`pii=1` 會留下稽核紀錄 |
| `GET admin/schema` | 管理員 | 欄位規格，不含資料 |
| `GET admin/records` | 管理員 | 資料清單 |
| `GET admin/records/{entity}/{id}` | 管理員 | 一筆資料與關聯 |
| `PATCH admin/records/{entity}/{id}` | 管理員 | 只有欄位規格標示可以修改的欄位；需要版本與原因 |
| `GET admin/records/{entity}/{id}/impact` | 管理員 | 刪除的影響範圍 |
| `POST admin/records/{entity}/{id}/delete` | 管理員 | 需要版本與原因 |
| `POST admin/requests/{id}/approve` | 管理員 | 待簽核的用車申請 |
| `POST admin/requests/{id}/reject` | 管理員 | 待簽核的用車申請；需要原因 |
| `GET admin/reports/summary` | 管理員 | 彙總數字 |
| `GET admin/reports/export` | 管理員 | CSV |
| `GET admin/health` | 管理員 | 版本、筆數與異常；不含資料內容 |
| `GET admin/web-sessions` | 管理員 | 有效的網頁登入；不含權杖 |
| `POST admin/web-sessions/revoke-others` | 管理員 | 自己以外的網頁登入；不影響 App |
| `DELETE admin/web-sessions/{id}` | 管理員 | 一個網頁登入；App 的配對回 `404` |
| `GET admin/totp` | 管理員 | 兩步驟驗證的狀態與驗證器名稱；不含密鑰與恢復碼 |
| `POST admin/totp/verify` | 管理員 | 這台裝置的敏感操作再驗證 |
| `POST admin/totp/authenticators` | 管理員 | 登記驗證器；密鑰只在這個回應出現一次 |
| `POST admin/totp/authenticators/{id}/confirm` | 管理員 | 只有登記的那台裝置；第一個驗證器的回應含恢復碼（只出現一次） |
| `POST admin/totp/authenticators/{id}/remove` | 管理員 | 需要驗證碼或恢復碼；最後一個不能移除 |
| `POST admin/totp/recovery-codes` | 管理員 | 需要驗證碼或恢復碼；舊的恢復碼全部失效 |
| `POST admin/totp/disable` | 管理員 | 需要驗證碼或恢復碼 |

## 3. 每一種資料（物件層級）

寫入依「主機上現存的那一筆」與「送來的內容」兩邊檢查：不能把別人的改成自己的，也不能把自己的改給別人；
用 `create` 覆寫已經存在或已經刪除的資料時，依修改的規則檢查。

| 資料 | 管理員 | 駕駛：讀取 | 駕駛：寫入 | 檢視者 |
| --- | --- | --- | --- | --- |
| `trip` 車趟 | 全部 | 自己的 | 建立、修改自己的；不能刪除 | 讀取 |
| `tripRequest` 用車申請 | 全部 | 這次配對建立的 | 建立待簽核的、修改或取消自己待簽核的；不能填簽核欄位 | 讀取 |
| `inspection` 巡檢 | 全部 | 自己的 | 建立、修改自己的；不能刪除 | 讀取 |
| `driver` 駕駛人 | 全部 | 全部（§4 遮蔽） | 不能 | 讀取（遮蔽） |
| `vehicle`、`preset`、`part`、`maintenance`、`maintenanceItem`、`workOrder` | 全部 | 全部 | 不能 | 讀取 |

「自己的」依管理員綁定的駕駛人判斷；還沒有綁定的駕駛裝置收不到任何車趟與巡檢（[`protocol.md`](protocol.md) §2.1、§5）。

## 4. 欄位層級

- **駕駛人**：檢視者與其他駕駛只收到 `entityUUID`、`name`、`lastModifiedAt` 與封存狀態（`isArchived`、`archivedAt`）；`licenseNumber`、`phoneNumber`、`notes` 是空字串，
  其他欄位（包括以後新增、主機還不認得的）一律移除。綁定的駕駛看得到自己那一筆的完整內容。
- **用車申請**：駕駛不能填 `approvedAt`、`approvedBy`、`rejectionReason`、`resultingTripUUID`，也不能換申請人。
- **裝置與配對碼**：任何回應都沒有權杖、權杖的雜湊或既有的配對碼。

## 5. 撤銷與配對碼

- 撤銷裝置、撤銷網頁登入、把管理員降級，立即失效。
- 管理員撤銷或降級另一位管理員時，那台裝置**建立、還沒有使用的配對碼**一併刪除，避免之後仍能用來配對；數量記在稽核紀錄的 `codes`。
  自行登出（`POST /unpair`）與登入到期不影響已經發出去的配對碼；其他管理員之後以 `DELETE admin/devices/{id}` 撤銷這台已經登出的裝置時，會刪除它留下的配對碼。
- 身分與權限在請求的內容完整收到之後才確認；會改變權限的操作（撤銷、改角色、建立管理員配對碼）在寫入的同一個交易裡再確認一次操作者仍是可以使用的管理員。

## 6. 被拒絕的請求

- 已配對的裝置使用角色不允許的端點（`role`）、回報範圍外的車趟位置（`scope`）、網頁的來源驗證失敗（`csrf`），在稽核紀錄留下 `denied`，
  只記端點的樣式與原因。每台裝置每小時最多 20 筆；主機健康顯示過去 24 小時的數量。
- `POST events` 逐筆拒絕的內容與原因在修改前後歷史（[`audit-history.md`](audit-history.md)）。

## 7. 測試

- `conformance/routes.test.mjs`：路由表（TypeScript、PHP）、本文件與測試清單 `conformance/routes.mjs` 必須完全相同。
- `conformance/authorization-suite.mjs`：對每一個端點測試沒有登入、無效與已撤銷的權杖、角色不足、其他方法、缺少 CSRF 權杖；
  對每一種資料測試別人的資料、接收、覆寫、刪除、讀取範圍、個資欄位；並確認被拒絕的請求沒有改變任何資料。

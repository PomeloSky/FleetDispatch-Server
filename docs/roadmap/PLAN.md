# 主機開發計畫（1.3–1.5）

依擁有者 2026-12-24 確認的「方案三」。**本 repo 是公開的**：這裡只放主機這一側要做的項目與規則；完整計畫（含 App 尚未公開的內容）保存在擁有者的專案檔案與 App 的私有 repo。
App 側的項目只在 [CONTRACT.md](CONTRACT.md) 以「主機提供的能力」記錄。目前進度見 [STATUS.md](STATUS.md)。

## 規則

- 分支 `feat/server-1.3`、`feat/server-1.4`、`feat/server-1.5`。第一版從最新的 `origin/main` 開始；之後的版本在前一版合併後從 `main` 開始，還沒合併就從前一版通過驗收的 SHA 開始並記下基底。
- 不直接推 `main`、不 force push、不刪歷史分支、不自動合併、不部署、不發布、不存取正式主機或真實車隊的資料。
- 不新增付費服務或付費 CI，不使用中國開發的模型或服務。
- 每一批只處理一個可驗收的變更：測試 → 實作 → 檢查 diff → 執行驗證 → 更新 STATUS.md → commit → push → 核對遠端 SHA。
- 三種部署（Cloudflare D1、Docker／Node、PHP）行為一致；舊 App（8.0、8.1）、1.1／1.2 的資料與既有設定照舊可用；缺能力時明確降級。
- 沒有實際執行的測試不標示 PASS。狀態：TODO、DOING、IMPLEMENTED、PASS、FAIL、BLOCKED、NOT RUN。
- 提交身分與發布限制見 [`../release-checklist.md`](../release-checklist.md)。

## 1.3｜測試穩定與主機管理

| ID | 驗收 |
| --- | --- |
| P0-09 | 核對 Actions 43664860046 與 43704588435；PHP 8.4＋SQLite 以獨立暫存資料庫至少五輪，記錄每輪結果與失敗原因 |
| E01 | 主機健康頁：版本、資料量、同步與異常；限管理員 |
| E02 | 裝置活動頁：最近連線、版本與相容性；舊用戶端的未知值明示 |
| E04 | 管理員 TOTP：維護中的標準套件；啟用確認、恢復碼、停用、防鎖死；三種部署一致 |
| E05 | 檢視與撤銷個別或其他網頁工作階段；撤銷後立即失效；不誤撤 App 配對 |
| E06 | 操作稽核：篩選、分頁、授權匯出；操作者、時間、結果與變更摘要；遮蔽敏感值 |
| E09 | 升級預檢：版本、遷移、備份與不相容項；預檢不寫入業務資料 |
| E11 | 手機、平板的管理後台：導覽、表格、表單、鍵盤與彈窗 |

## 1.4 與 1.5

項目與順序依擁有者的完整計畫，開始該版本時再把主機側的驗收寫進這裡。

## 每批的驗證

```sh
npm ci && npm run typecheck && npm run check:web && git diff --check
scripts/test-local.sh all                      # 與 CI 相同的五種組合（需要 docker）
FD_ROUNDS=5 scripts/test-local.sh php-sqlite   # 連跑五輪
```

修改 `web/` 或 `spec/` 之後先執行 `npm run build:web`。安全審查 S01–S15 的結果記在 STATUS.md。

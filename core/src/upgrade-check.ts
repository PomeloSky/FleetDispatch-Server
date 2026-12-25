// 升級預檢（1.3.0，docs/migration.md「升級預檢」）：以新版本的程式檢查現有的資料庫，列出版本、將執行的遷移與需要先處理的項目。
// 只送出 SELECT 與 PRAGMA，不寫入任何資料。Docker 由 docker/src/admin-tools.ts、D1 由 scripts/precheck-d1.mjs 呼叫；PHP 是 php/src/UpgradeCheck.php。

import { SCHEMA_V4_TABLES, SCHEMA_VERSION, V4_COLUMNS } from './db.ts';
import { SERVER_VERSION } from './version.ts';

export interface CheckItem {
  code: string;
  /** `error`：不能升級，要先處理；`warning`：升級前請確認；`info`：說明。 */
  level: 'error' | 'warning' | 'info';
  message: string;
}

export interface UpgradeReport {
  serverVersion: string;
  /** 資料庫目前的版本；還沒有資料庫（新安裝）時是 null。 */
  schemaVersion: number | null;
  targetSchemaVersion: number;
  /** 第一次啟動時會執行的遷移。 */
  pending: { to: number; description: string }[];
  counts: { records: number; devices: number; audit: number; history: number };
  items: CheckItem[];
  ok: boolean;
}

type Query = <T = Record<string, unknown>>(sql: string) => Promise<T[]>;

const STEPS: [number, string][] = [
  [2, '每筆資料的版本、修改前後歷史、事件冪等；清除 1.0–1.1 稽核紀錄中駕駛人的個資摘要'],
  [3, '網頁管理改用 Cookie 登入；1.1 存在瀏覽器的登入最多再用 30 天'],
  [4, '裝置活動、稽核紀錄的結果、兩步驟驗證（只新增欄位與資料表）'],
];

export async function upgradeCheck(query: Query, environment: (pending: boolean) => CheckItem[] = () => []): Promise<UpgradeReport> {
  const tables = new Set((await query<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table'`)).map((r) => r.name));
  const count = async (table: string, where = '') => (tables.has(table) ? Number((await query<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} ${where}`))[0]?.n ?? 0) : 0);
  const columns = async (table: string) => new Set(tables.has(table) ? (await query<{ name: string }>(`PRAGMA table_info(${table})`)).map((r) => r.name) : []);
  const items: CheckItem[] = [];
  const add = (code: string, level: CheckItem['level'], message: string) => items.push({ code, level, message });

  const row = tables.has('fd_meta') ? (await query<{ v: string }>(`SELECT v FROM fd_meta WHERE k = 'schema'`))[0] : undefined;
  const schemaVersion = row === undefined ? null : Number(row.v);
  const fresh = !tables.has('fd_records');
  if (schemaVersion === null) {
    if (fresh) add('new-install', 'warning', '找不到資料：新安裝時是正常的；升級時請確認使用原本的 compose 檔、資料卷或資料庫。');
    else add('version-missing', 'warning', '有資料表但沒有版本紀錄（手動匯入的資料表）：第一次啟動時依實際的欄位判斷版本。');
  } else if (!Number.isInteger(schemaVersion) || schemaVersion < 1) {
    add('version-invalid', 'error', '資料庫的版本紀錄無法辨識，請先還原正常的備份。');
  } else if (schemaVersion > SCHEMA_VERSION) {
    add('schema-newer', 'error', `資料庫是較新的程式建立的（資料表版本 ${schemaVersion}，這個程式最多支援 ${SCHEMA_VERSION}）：請使用較新的程式，或還原升級前的備份。`);
  }

  const pending = schemaVersion !== null && schemaVersion < SCHEMA_VERSION ? STEPS.filter(([to]) => to > schemaVersion).map(([to, description]) => ({ to, description })) : [];
  if (pending.length > 0) {
    const devices = await columns('fd_devices');
    const v4 = SCHEMA_V4_TABLES.map((sql) => /CREATE TABLE IF NOT EXISTS (\w+)/.exec(sql)?.[1]).filter((t) => t !== undefined);
    if (v4.some((t) => tables.has(t)) || V4_COLUMNS.some(([t, c]) => t === 'fd_devices' && devices.has(c)) || (schemaVersion! < 2 && tables.has('fd_record_history'))) {
      add('partial-upgrade', 'info', '上一次升級沒有完成：啟動時會從未完成的項目繼續。');
    }
    if (schemaVersion! < 3) {
      const n = await count('fd_devices', `WHERE platform = 'web' AND revoked_at IS NULL AND token_hash IS NOT NULL`);
      if (n > 0) add('legacy-web-logins', 'info', `${n} 個 1.1 的網頁登入最多再用 30 天；打開網頁管理時會自動換成新的方式。`);
    }
  }
  if (!fresh) {
    const corrupt = await count('fd_records', `WHERE deleted = 0 AND (payload IS NULL OR json_valid(payload) = 0)`);
    if (corrupt > 0) add('corrupt-records', 'warning', `${corrupt} 筆資料的內容已經損壞（升級不會修復，也不會刪除）：建議先從備份還原。`);
  }
  items.push(...environment(pending.length > 0 || (schemaVersion === null && !fresh)));
  return {
    serverVersion: SERVER_VERSION, schemaVersion, targetSchemaVersion: SCHEMA_VERSION, pending,
    counts: { records: await count('fd_records', 'WHERE deleted = 0'), devices: await count('fd_devices', 'WHERE revoked_at IS NULL'), audit: await count('fd_audit'), history: await count('fd_record_history') },
    items, ok: !items.some((i) => i.level === 'error'),
  };
}

/** 給人看的文字。 */
export function formatReport(r: UpgradeReport): string {
  const LEVEL = { error: '不能升級', warning: '請先確認', info: '說明' };
  return [
    `FleetDispatch Server ${r.serverVersion} 升級預檢（只讀取，沒有修改任何資料）`,
    `資料表版本：${r.schemaVersion ?? '（沒有）'} → ${r.targetSchemaVersion}`,
    `資料：${r.counts.records} 筆，裝置 ${r.counts.devices} 台，稽核 ${r.counts.audit} 筆，修改歷史 ${r.counts.history} 筆`,
    r.pending.length ? '啟動新版本時會執行：' : r.schemaVersion === null ? '第一次啟動時會建立或補齊資料表。' : '不需要遷移資料表。',
    ...r.pending.map((p) => `  版本 ${p.to}：${p.description}`),
    ...r.items.map((i) => `[${LEVEL[i.level]}] ${i.message}`),
    r.ok ? '結果：可以升級。' : '結果：請先處理「不能升級」的項目。',
  ].join('\n');
}

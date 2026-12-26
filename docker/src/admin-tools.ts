// FleetDispatch Server（Docker）的維護工具：備份資料庫、恢復第一次設定（管理員裝置遺失時）。
//
//   docker compose exec fleetdispatch node docker/src/admin-tools.ts backup
//   docker compose exec fleetdispatch node docker/src/admin-tools.ts reset-admins
//   docker compose exec fleetdispatch node docker/src/admin-tools.ts setup-token
//   docker compose run --rm fleetdispatch node docker/src/admin-tools.ts restore backups/<檔名>.sqlite   （主機必須先停止）
//   docker compose run --rm fleetdispatch node docker/src/admin-tools.ts precheck [--json]   （升級預檢；建置新版本之後、重新啟動之前）
//
// 本機開發時以 FD_DATA_DIR 指定資料夾。

import { accessSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statfsSync, statSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { type CheckItem, formatReport, upgradeCheck } from '../../core/src/upgrade-check.ts';
import { createPrivately, keepPrivate } from './private-files.ts';

const dataDir = process.env.FD_DATA_DIR ?? '/data';
const dbPath = join(dataDir, 'fleetdispatch.sqlite');
const command = process.argv[2] ?? '';
createPrivately();

function open(): DatabaseSync {
  if (!existsSync(dbPath)) {
    console.error(`找不到資料庫：${dbPath}（主機至少要啟動過一次）`);
    process.exit(1);
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA busy_timeout = 5000;');
  if (!hasTables(db)) {
    db.close();
    console.error('資料庫還是空的：主機啟動後還沒有收過請求。請先用瀏覽器打開網頁管理或 /api/v1/info 一次，再執行這個指令。');
    process.exit(1);
  }
  return db;
}

/** 有沒有主機的資料表：第一個請求才會建立。 */
function hasTables(db: DatabaseSync): boolean {
  return db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'fd_audit'`).get() !== undefined;
}

/** 維護操作的稽核紀錄（1.3.0，docs/audit-history.md §3）。舊版本的資料庫還沒有 outcome 欄位，升級時會補上 `ok`。 */
function audit(db: DatabaseSync, operation: string, summary: Record<string, unknown>): void {
  const hasOutcome = db.prepare(`SELECT 1 FROM pragma_table_info('fd_audit') WHERE name = 'outcome'`).get() !== undefined;
  db.prepare(`INSERT INTO fd_audit (at, device_id, device_name, entity, entity_id, operation, summary${hasOutcome ? ', outcome' : ''})
    VALUES (?, '', '主機的維護指令', 'server', '', ?, ?${hasOutcome ? `, 'ok'` : ''})`)
    .run(Date.now(), operation, JSON.stringify(summary));
}

/**
 * 還原之前保存目前的資料庫（回傳檔名）。先把 WAL 併入資料庫檔案：主機不正常結束時，最近的資料可能只在 -wal 裡。
 * 這個步驟需要獨占資料庫，所以主機還在執行時會失敗，不繼續還原。資料庫已經損毀、無法開啟時，原樣保存全部的檔案。
 */
function keepCurrent(): string | null {
  if (!existsSync(dbPath)) return null;
  const kept = join(dataDir, `fleetdispatch.before-restore-${Date.now()}.sqlite`);
  try {
    const db = new DatabaseSync(dbPath, { timeout: 2000 });
    try {
      const mode = db.prepare('PRAGMA journal_mode = DELETE').get() as { journal_mode: string };
      if (mode.journal_mode !== 'delete') throw new Error('database is locked');
    } finally {
      db.close();
    }
  } catch (e) {
    if (/locked|busy/i.test((e as Error).message)) {
      console.error('主機還在執行，沒有還原。請先停止主機（docker compose stop fleetdispatch）再試。');
      process.exit(1);
    }
    for (const suffix of ['-wal', '-shm']) if (existsSync(dbPath + suffix)) copyFileSync(dbPath + suffix, kept + suffix);
  }
  copyFileSync(dbPath, kept);
  return kept;
}

/** 升級預檢的環境項目：備份的空間與寫入權限。 */
function environmentChecks(pending: boolean): CheckItem[] {
  const items: CheckItem[] = [];
  const add = (code: string, level: CheckItem['level'], message: string) => items.push({ code, level, message });
  try {
    accessSync(dataDir, constants.W_OK);
  } catch {
    add('data-not-writable', 'error', `資料夾 ${dataDir} 不能寫入：升級前的備份與資料庫都需要寫入。`);
  }
  if (pending) {
    const size = statSync(dbPath).size;
    const fs = statfsSync(dataDir);
    const free = Number(fs.bavail) * Number(fs.bsize);
    if (free < size * 2) add('disk-space', 'error', `可用空間不足：升級前的備份需要約 ${Math.ceil(size / 1048576)} MB，目前剩 ${Math.floor(free / 1048576)} MB。`);
    add('backup-automatic', 'info', '啟動新版本時會先自動備份在同一個資料夾；仍建議另外保存一份（admin-tools.ts backup）。');
  }
  return items;
}

switch (command) {
  case 'precheck': {
    // 唯讀開啟；主機執行中也可以使用
    const db = existsSync(dbPath) ? new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 }) : new DatabaseSync(':memory:');
    const report = await upgradeCheck(async <T>(sql: string) => db.prepare(sql).all() as T[], environmentChecks);
    db.close();
    console.log(process.argv.includes('--json') ? JSON.stringify(report, null, 2) : formatReport(report));
    process.exit(report.ok ? 0 : 2);
    break;
  }
  case 'backup': {
    // VACUUM INTO 產生一致的完整副本，主機執行中也可以使用。
    const db = open();
    const dir = join(dataDir, 'backups');
    mkdirSync(dir, { recursive: true });
    keepPrivate(dataDir);
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
    const file = join(dir, `fleetdispatch-${stamp}.sqlite`);
    if (existsSync(file)) {
      console.error(`備份檔已經存在：${file}`);
      process.exit(1);
    }
    try {
      db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
    } catch (e) {
      rmSync(file, { force: true }); // 不留下不完整的備份
      console.error(`備份失敗，沒有產生備份檔：${(e as Error).message}`);
      process.exit(1);
    }
    audit(db, 'backup', { file: basename(file) });
    db.close();
    console.log(`已備份：${file}`);
    break;
  }
  case 'reset-admins': {
    // 撤銷所有管理員裝置；之後設定碼重新生效，可以讓新的裝置成為管理員。資料不受影響。
    const db = open();
    const result = db.prepare(`UPDATE fd_devices SET revoked_at = ?, token_hash = NULL WHERE role = 'admin' AND revoked_at IS NULL`).run(Date.now());
    // 這些管理員建立、還沒有使用的配對碼一併失效
    const codes = db.prepare(`DELETE FROM fd_pairing_codes WHERE used_at IS NULL AND created_by IN (SELECT device_id FROM fd_devices WHERE role = 'admin' AND revoked_at IS NOT NULL)`).run();
    audit(db, 'reset-admins', { count: Number(result.changes), codes: Number(codes.changes) });
    db.close();
    console.log(`已撤銷 ${Number(result.changes)} 台管理員裝置。請在 App 以設定碼重新連線，成為管理員。`);
    break;
  }
  case 'restore': {
    // 以備份取代資料庫（主機必須停止）：先檢查備份檔可以開啟，再刪除舊的 -wal／-shm 並複製。
    const arg = process.argv[3];
    if (!arg) {
      console.error('用法：node docker/src/admin-tools.ts restore backups/<檔名>.sqlite');
      process.exit(1);
    }
    const source = isAbsolute(arg) ? arg : join(dataDir, arg);
    if (!existsSync(source)) {
      console.error(`找不到備份檔：${source}`);
      process.exit(1);
    }
    const check = new DatabaseSync(source, { readOnly: true });
    const ok = check.prepare(`PRAGMA integrity_check`).get() as { integrity_check?: string } | undefined;
    const usable = ok?.integrity_check === 'ok' && hasTables(check);
    check.close();
    if (ok?.integrity_check !== 'ok') {
      console.error('備份檔損毀，沒有還原。');
      process.exit(1);
    }
    if (!usable) {
      console.error('備份檔沒有主機的資料表，沒有還原。');
      process.exit(1);
    }
    const kept = keepCurrent();
    // 先複製到暫存檔再取代：空間不足時原本的資料庫不受影響
    copyFileSync(source, `${dbPath}.restoring`);
    for (const suffix of ['-wal', '-shm']) rmSync(dbPath + suffix, { force: true });
    renameSync(`${dbPath}.restoring`, dbPath);
    keepPrivate(dataDir); // 複製的檔案沿用來源的權限
    const restored = open();
    audit(restored, 'restore', { file: basename(source) });
    restored.close();
    console.log(`已從 ${source} 還原。${kept ? `原本的資料庫另存為 ${basename(kept)}。` : ''}`);
    break;
  }
  case 'setup-token': {
    if (process.env.FD_SETUP_TOKEN) {
      console.log('設定碼由環境變數 FD_SETUP_TOKEN 提供（請查看 compose.yaml）。');
      break;
    }
    if (process.env.FD_SETUP_TOKEN_FILE) {
      console.log('設定碼在 FD_SETUP_TOKEN_FILE 指定的檔案。');
      break;
    }
    const file = join(dataDir, 'setup-token.txt');
    console.log(existsSync(file) ? readFileSync(file, 'utf8').trim() : '尚未產生設定碼（主機至少要啟動過一次）。');
    break;
  }
  default:
    console.log('用法：node docker/src/admin-tools.ts <precheck [--json]|backup|restore <檔案>|reset-admins|setup-token>');
    process.exit(command ? 1 : 0);
}

// 資料夾裡的資料庫、備份與設定碼只有執行主機的帳號可以讀寫（檔案 0600、備份資料夾 0700；1.3.0，docs/deployment-security.md §5）。

import { chmodSync, lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** 新建立的檔案與資料夾只給自己的帳號；開啟資料庫之前呼叫（SQLite 的 -wal、-shm 與資料庫檔案的權限相同）。 */
export function createPrivately(): void {
  process.umask(0o077);
}

/** 限制一個檔案或資料夾的權限；沒有作用時（不是擁有者、檔案系統不支援）回傳 false。檔案不存在、是符號連結時不處理。 */
function restrict(path: string): boolean {
  try {
    const s = lstatSync(path);
    if (!(s.isFile() || s.isDirectory()) || (s.mode & 0o077) === 0) return true;
    chmodSync(path, s.isDirectory() ? 0o700 : 0o600);
    return (lstatSync(path).mode & 0o077) === 0;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

const list = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

/** 收緊已經存在的檔案（以前的版本建立、複製進來的備份）。不能修改時只警告，主機照常執行。 */
export function keepPrivate(dataDir: string): void {
  const paths = [
    ...list(dataDir).filter((f) => /^fleetdispatch\.(sqlite|before-restore-)/.test(f) || f === 'setup-token.txt' || f === 'backups'),
    ...list(join(dataDir, 'backups')).filter((f) => f.includes('.sqlite')).map((f) => join('backups', f)),
  ];
  const failed = paths.filter((p) => !restrict(join(dataDir, p)));
  if (failed.length > 0) {
    console.error(`警告：不能限制 ${failed.slice(0, 3).join('、')}${failed.length > 3 ? ` 等 ${failed.length} 個項目` : ''} 的權限，`
      + `主機上的其他帳號可能讀得到。主機照常執行；請確認 ${dataDir} 的擁有者與檔案系統（docs/deployment-security.md §5）。`);
  }
}

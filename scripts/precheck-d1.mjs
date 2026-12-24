// Cloudflare D1 的升級預檢（docs/migration.md「升級預檢」）：以 wrangler 查詢現有的資料庫，只送出 SELECT 與 PRAGMA table_info。
//   npm run cf:precheck                正式的資料庫（唯讀查詢）
//   npm run cf:precheck -- --local     本機的資料庫；其他參數（例如 --persist-to、--config）原樣交給 wrangler
//   加上 --json 輸出 JSON。結束代碼：0 可以升級、2 有不能升級的項目、1 無法檢查。
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { formatReport, upgradeCheck } from '../core/src/upgrade-check.ts';

const args = process.argv.slice(2).filter((a) => a !== '--json');
const target = args.includes('--local') || args.includes('--remote') ? [] : ['--remote'];
const config = args.some((a) => a.startsWith('--config')) ? [] : ['--config', 'cloudflare/wrangler.toml'];
const run = promisify(execFile);

async function query(sql) {
  const { stdout } = await run('npx', ['wrangler', 'd1', 'execute', 'DB', ...config, ...target, ...args, '--json', '--command', sql], { maxBuffer: 1 << 24 });
  return JSON.parse(stdout.slice(stdout.indexOf('[')))[0].results;
}

try {
  const report = await upgradeCheck(query, (pending) => (pending
    ? [{ code: 'backup-manual', level: 'warning', message: 'D1 不會自動備份：部署前請先以 wrangler d1 export 匯出一份。' }] : []));
  console.log(process.argv.includes('--json') ? JSON.stringify(report, null, 2) : formatReport(report));
  process.exit(report.ok ? 0 : 2);
} catch (e) {
  console.error('無法檢查：', e.stderr || e.message);
  process.exit(1);
}

// FleetDispatch Server — Docker／Node 版（Node 24 內建 node:sqlite，沒有原生相依套件）。
// 執行：node docker/src/server.ts（Node 24 直接執行 TypeScript）。設定見 docs/setup-docker.md。

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';

import type { SqlDb, SqlStatement } from '../../core/src/db.ts';
import { SCHEMA_VERSION } from '../../core/src/db.ts';
import { handleRequest, LIMITS } from '../../core/src/handler.ts';
import type { ServerConfig } from '../../core/src/types.ts';
import { SERVER_VERSION } from '../../core/src/version.ts';
import { isOn, isPlaceholderToken, parseRetentionDays } from '../../core/src/util.ts';
import { parseAdminPath } from '../../core/src/web.ts';
import { createPrivately, keepPrivate } from './private-files.ts';

class NodeSqliteDb implements SqlDb {
  db: DatabaseSync;
  cache = new Map<string, StatementSync>();

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
  }

  private stmt(sql: string): StatementSync {
    let s = this.cache.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.cache.set(sql, s);
    }
    return s;
  }

  async all<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.stmt(sql).all(...(params as never[])) as T[];
  }

  async first<T>(sql: string, params: unknown[] = []): Promise<T | null> {
    return (this.stmt(sql).get(...(params as never[])) as T | undefined) ?? null;
  }

  async run(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
    return { changes: Number(this.stmt(sql).run(...(params as never[])).changes) };
  }

  /** 同步執行整個交易：Node 的事件迴圈不會在中途插入其他請求。 */
  async batch(statements: SqlStatement[]): Promise<{ changes: number }[]> {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const out = statements.map((s) => ({ changes: Number(this.stmt(s.sql).run(...((s.params ?? []) as never[])).changes) }));
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  async describe(): Promise<{ database: string; bytes: number | null }> {
    const v = this.db.prepare('SELECT sqlite_version() AS v').get() as { v: string };
    const pages = this.db.prepare('PRAGMA page_count').get() as { page_count: number };
    const size = this.db.prepare('PRAGMA page_size').get() as { page_size: number };
    return { database: `SQLite ${v.v}`, bytes: Number(pages.page_count) * Number(size.page_size) };
  }

  close(): void {
    this.db.close();
  }
}

const dataDir = process.env.FD_DATA_DIR ?? '/data';
const port = Number(process.env.FD_PORT ?? '8080');
const host = process.env.FD_HOST ?? '0.0.0.0';
/** 信任的反向代理層數（0＝不採信 X-Forwarded-For；1＝前面有一層反向代理，最常見）。 */
const trustedHops = Math.max(0, Math.floor(Number(process.env.FD_TRUST_PROXY ?? '0')) || 0);

createPrivately();
mkdirSync(dataDir, { recursive: true });

/** 設定碼：環境變數 FD_SETUP_TOKEN，或 FD_SETUP_TOKEN_FILE 指定的檔案（例如 Docker secrets）；都沒有時產生一組存在資料夾（不寫進日誌）。 */
function setupToken(): string {
  let env = process.env.FD_SETUP_TOKEN?.trim();
  const secret = process.env.FD_SETUP_TOKEN_FILE?.trim();
  if (env && isPlaceholderToken(env)) {
    console.error('FD_SETUP_TOKEN 還是範例的文字，請換成自己的設定碼；這次改用自動產生的設定碼。');
    env = undefined;
  }
  if (env && secret) {
    console.error('FD_SETUP_TOKEN 與 FD_SETUP_TOKEN_FILE 只能設定一個，請刪除其中一個。');
    process.exit(1);
  }
  if (secret) {
    try {
      env = readFileSync(secret, 'utf8').trim();
    } catch {
      console.error(`讀不到 FD_SETUP_TOKEN_FILE 指定的檔案：${secret}`);
      process.exit(1);
    }
  }
  if (env) {
    if (env.length < 16) {
      console.error('FD_SETUP_TOKEN 至少要 16 個字元。');
      process.exit(1);
    }
    return env;
  }
  const file = join(dataDir, 'setup-token.txt');
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  const token = randomBytes(18).toString('base64url');
  writeFileSync(file, token + '\n', { mode: 0o600 });
  chmodSync(file, 0o600);
  return token;
}

const admin = parseAdminPath(process.env.FD_ADMIN_PATH);
if (admin.error) console.error(admin.error);
const retention = parseRetentionDays(process.env.FD_HISTORY_RETENTION_DAYS);
if (retention.error) console.error(retention.error);

const config: ServerConfig = {
  variant: 'docker',
  runtime: `Node.js ${process.versions.node}`,
  setupToken: setupToken(),
  defaultName: process.env.FD_SERVER_NAME?.trim() || 'FleetDispatch Server',
  adminPath: admin.path,
  historyRetentionDays: retention.days,
  totpDisabled: isOn(process.env.FD_TOTP_DISABLED),
  requireHttps: isOn(process.env.FD_REQUIRE_HTTPS),
  trustedProxies: trustedHops,
};
const dbFile = join(dataDir, 'fleetdispatch.sqlite');
keepPrivate(dataDir);
const db = new NodeSqliteDb(dbFile);

/**
 * 升級資料表前自動備份（1.2.0）：資料庫是舊版本時，先以 VACUUM INTO 複製一份一致的快照
 * `fleetdispatch.sqlite.before-v<新版本>-<時間>.bak`，再由第一個請求執行遷移（可重複執行）。
 */
function backupBeforeMigration(): void {
  let version: number;
  try {
    const row = db.db.prepare(`SELECT v FROM fd_meta WHERE k = 'schema'`).get() as { v: string } | undefined;
    if (!row) return;
    version = Number(row.v);
  } catch {
    return; // 新的資料庫：沒有東西要備份
  }
  if (!(version < SCHEMA_VERSION)) return;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = `${dbFile}.before-v${SCHEMA_VERSION}-${stamp}.bak`;
  db.db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  console.log(`資料表將由版本 ${version} 升級到 ${SCHEMA_VERSION}；升級前的備份：${target}`);
}
backupBeforeMigration();

/** 來源 IP：X-Forwarded-For 最左邊的值由用戶端自己填、可以偽造，只採用信任的代理在右邊附加的值。 */
function clientIp(req: IncomingMessage): string {
  if (trustedHops > 0) {
    const raw = req.headers['x-forwarded-for'];
    const entries = (Array.isArray(raw) ? raw.join(',') : (raw ?? '')).split(',').map((s) => s.trim()).filter((s) => s.length > 0);
    const ip = entries[entries.length - trustedHops];
    if (ip) return ip;
  }
  return req.socket.remoteAddress ?? '';
}

async function readBody(req: IncomingMessage): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > LIMITS.maxBodyBytes) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function onRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const started = Date.now();
  const method = (req.method ?? 'GET').toUpperCase();
  let status = 500;
  try {
    const body = method === 'GET' || method === 'HEAD' ? null : await readBody(req);
    if (body === null && method !== 'GET' && method !== 'HEAD') {
      status = 413;
      res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: { code: 'payload_too_large', message: '請求本體超過 5 MB' } }));
      req.destroy();
      return;
    }
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue;
      headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    }
    const url = `http://${req.headers.host ?? 'localhost'}${req.url ?? '/'}`;
    const request = new Request(url, { method, headers, body: body && body.length > 0 ? body : undefined });
    const response = await handleRequest(request, { db, config, clientIp: clientIp(req) });
    status = response.status;
    const out: Record<string, string | string[]> = {};
    response.headers.forEach((v, k) => {
      if (k !== 'set-cookie') out[k] = v;
    });
    // Set-Cookie 不能以逗號合併（日期裡有逗號），逐一送出
    const cookies = response.headers.getSetCookie();
    if (cookies.length > 0) out['set-cookie'] = cookies;
    res.writeHead(response.status, out);
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (e) {
    console.error('[fleetdispatch-server]', e);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: { code: 'server_error', message: '主機內部錯誤' } }));
  } finally {
    // 只記方法、路徑（不含查詢字串）、狀態與耗時；不記任何標頭（權杖在 Authorization）。
    const path = (req.url ?? '').split('?')[0];
    console.log(`${new Date().toISOString()} ${method} ${path} ${status} ${Date.now() - started}ms`);
  }
}

const server = createServer((req, res) => {
  void onRequest(req, res);
});
server.requestTimeout = 60_000;
server.listen(port, host, () => {
  console.log(`FleetDispatch Server ${SERVER_VERSION}（Docker）在 http://${host}:${port}，資料：${dataDir}`);
  console.log(config.adminPath ? `網頁管理：<主機網址>${config.adminPath}（首頁是 App 介紹）` : '網頁管理已關閉（FD_ADMIN_PATH）。');
  if (!process.env.FD_SETUP_TOKEN && !process.env.FD_SETUP_TOKEN_FILE) {
    console.log(`沒有設定 FD_SETUP_TOKEN：第一次設定用的設定碼已存在 ${join(dataDir, 'setup-token.txt')}（docker compose exec 後以 cat 查看）。`);
  }
});

function shutdown(): void {
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

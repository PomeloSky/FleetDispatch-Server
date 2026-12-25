// 在本機以暫存資料夾啟動每一種主機（Docker／Node、PHP＋SQLite、PHP＋MySQL），供 *-local.test.mjs 使用。
// 需要的資料庫由測試自己建立（1.2.0 的結構檔在 fixtures/）；MySQL 只用測試專用的空資料庫（FD_DB_NAME 的名稱含 migrate 或 test）。

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const SETUP = 'migration-v3-setup-token';
export const APPLE = 978307200;
export const uuid = () => crypto.randomUUID().toUpperCase();
export const only = (process.env.FD_LOCAL_VARIANTS ?? 'node,php').split(',').map((s) => s.trim()).filter(Boolean);
export const hasPhp = spawnSync('php', ['-r', 'exit(extension_loaded("pdo_sqlite") ? 0 : 1);']).status === 0;
export const fixture = (driver) => readFileSync(new URL(`./fixtures/schema-1.2.0.${driver}.sql`, import.meta.url), 'utf8');
export const statements = (sql) => sql.split('\n').filter((l) => !l.trimStart().startsWith('--')).join('\n').split(';').map((s) => s.trim()).filter(Boolean);

/** 直接存取資料庫（不經過主機）：SQLite 用 node:sqlite；MySQL 以 php 的 PDO。 */
export function sqliteAccess(file) {
  return {
    exec(list) {
      const db = new DatabaseSync(file, { timeout: 5000 });
      for (const [sql, params = []] of list) db.prepare(sql).run(...params);
      db.close();
    },
    all(sql) {
      const db = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
      const rows = db.prepare(sql).all().map((r) => ({ ...r }));
      db.close();
      return rows;
    },
  };
}
export const MYSQL = { host: process.env.FD_DB_HOST ?? '127.0.0.1', name: process.env.FD_DB_NAME ?? '', user: process.env.FD_DB_USER ?? '', password: process.env.FD_DB_PASSWORD ?? '' };
export const DSN = `mysql:host=${MYSQL.host};port=3306;dbname=${MYSQL.name};charset=utf8mb4`;
function mysqlAccess() {
  const run = (list, fetch) => {
    const code = `$j = json_decode(stream_get_contents(STDIN), true); $p = new PDO($j["dsn"], $j["user"], $j["password"], [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_STRINGIFY_FETCHES => false, PDO::ATTR_EMULATE_PREPARES => false]);
      $out = []; foreach ($j["list"] as $q) { $s = $p->prepare($q[0]); $s->execute($q[1] ?? []); if ($j["fetch"]) { $out = $s->fetchAll(PDO::FETCH_ASSOC); } } echo json_encode($out);`;
    const r = spawnSync('php', ['-r', code], { input: JSON.stringify({ dsn: DSN, user: MYSQL.user, password: MYSQL.password, list, fetch }), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    return JSON.parse(r.stdout);
  };
  return { exec: (list) => void run(list, false), all: (sql) => run([[sql]], true) };
}

export const VARIANTS = {
  node: {
    driver: 'sqlite',
    access: (dir) => sqliteAccess(join(dir, 'fleetdispatch.sqlite')),
    start: (dir, port, { env = {} } = {}) => spawn(process.execPath, ['docker/src/server.ts'], {
      env: { ...process.env, FD_DATA_DIR: dir, FD_HOST: '127.0.0.1', FD_PORT: String(port), FD_SETUP_TOKEN: SETUP, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
    }),
  },
  php: { driver: 'sqlite', access: (dir) => sqliteAccess(join(dir, 'fleetdispatch.sqlite')), start: (dir, port, { php } = {}) => startPhp(dir, port, `['dsn' => 'sqlite:${join(dir, 'fleetdispatch.sqlite')}']`, 1, php) },
  mysql: { driver: 'mysql', access: mysqlAccess, start: (dir, port, { php } = {}) => startPhp(dir, port, `['dsn' => '${DSN}', 'user' => '${MYSQL.user}', 'password' => '${MYSQL.password}']`, 1, php) },
};
/** 寫好 config.php（$extra 是其他設定的 PHP 原始碼），以 PHP 內建伺服器啟動。 */
export function startPhp(dir, port, db, workers = 1, extra = '', app = 'php') {
  const config = join(dir, 'config.php');
  writeFileSync(config, `<?php\nreturn ['setup_token' => '${SETUP}', 'db' => ${db}, 'admin_path' => '/admin', ${extra}];\n`);
  return spawn('php', ['-S', `127.0.0.1:${port}`, `${app}/public/index.php`], { env: { ...process.env, FD_PHP_CONFIG: config, ...(workers > 1 ? { PHP_CLI_SERVER_WORKERS: String(workers) } : {}) },
    // 多個工作程序時自成一個程序群組：PHP 8.1 結束主程序時不會一起結束工作程序，要整組停止
    stdio: ['ignore', 'pipe', 'pipe'], detached: workers > 1,
  });
}

/** 啟動主機並執行 fn(call, info, log, raw)；options：env（Node 的環境變數）、php（config.php 的其他設定）、status（預期 info 回的狀態，預設 200）。 */
export async function withServer(variant, dir, fn, options = {}) {
  const port = 21000 + Math.floor(Math.random() * 400);
  const child = options.start ? options.start(dir, port) : VARIANTS[variant].start(dir, port, options);
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const call = async (method, path, token, body) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/${path}`, {
      method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };
  /** 可以自訂 Host 等標頭的 GET；text 是 true 時回傳原文（../../ 開頭是 API 以外的網址）。 */
  const raw = (path, headers, plain = false) => new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port, path: path.startsWith('../../') ? path.slice(5) : `/api/v1/${path}`, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (d) => (text += d)).on('end', () => resolve({ status: res.statusCode, ...(plain ? { text } : { json: text ? JSON.parse(text) : null }) }));
    }).on('error', reject).end();
  });
  try {
    let info = null;
    for (let i = 0; i < 100 && info === null; i++) {
      info = await call('GET', 'info').then((r) => (r.status === (options.status ?? 200) ? r.json : null), () => null);
      if (info === null) await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(info, '主機沒有啟動：' + log);
    return await fn(call, info, () => log, raw);
  } finally {
    const done = new Promise((r) => child.once('exit', r));
    child.kill('SIGTERM');
    await done;
  }
}

/** 清空並建立 1.2.0 的資料表與一位管理員（回傳他的權杖）。 */
export function seed(db, driver) {
  if (driver === 'mysql') {
    assert.match(MYSQL.name, /migrate|test/, 'FD_DB_NAME 必須是測試專用的資料庫（名稱含 migrate 或 test）');
    const tables = db.all('SHOW TABLES').map((r) => Object.values(r)[0]);
    if (tables.length) db.exec(tables.map((t) => [`DROP TABLE ${t}`]));
  }
  db.exec(statements(fixture(driver)).map((sql) => [sql]));
  const now = Date.now();
  const token = 'w'.repeat(43);
  db.exec([
    ...[['schema', '3'], ['seq', '0'], ['serverId', uuid()], ['name', '1.2 的主機'], ['createdAt', String(now)], ...(driver === 'sqlite' ? [['guard', '0']] : [])]
      .map((kv) => ['INSERT INTO fd_meta (k, v) VALUES (?, ?)', kv]),
    [`INSERT INTO fd_devices (device_id, name, platform, role, token_hash, token_expires_at, paired_at, last_seen_at, identity) VALUES (?, '管理員的手機', 'ios', 'admin', ?, ?, ?, ?, ?)`,
      [uuid(), createHash('sha256').update(token).digest('hex'), now + 86400000, now, now, uuid()]],
  ]);
  return token;
}

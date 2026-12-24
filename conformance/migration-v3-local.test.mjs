// 1.2.0 的資料庫（資料表版本 3）升級到目前版本。以 1.2.0 的結構檔（fixtures/）建立資料庫、寫入資料，再啟動目前版本的主機：
// - SQLite 先自動備份；資料、修改歷史、稽核紀錄與裝置的登入不變；新欄位是「未知」與 ok；
// - 升級中斷（部分欄位與資料表已存在、版本還是 3）後重新啟動會完成；再次啟動不重複；
// - 舊的登入仍可使用，可以繼續寫入。
//
//   node --test conformance/migration-v3-local.test.mjs（Docker／Node、PHP＋SQLite；只用本機的暫存資料夾）
//   FD_LOCAL_VARIANTS=mysql FD_DB_HOST=… FD_DB_NAME=<測試專用的空資料庫> FD_DB_USER=… FD_DB_PASSWORD=… node --test …（會清空這個資料庫）

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

const SETUP = 'migration-v3-setup-token';
const APPLE = 978307200;
const uuid = () => crypto.randomUUID().toUpperCase();
const only = (process.env.FD_LOCAL_VARIANTS ?? 'node,php').split(',').map((s) => s.trim()).filter(Boolean);
const hasPhp = spawnSync('php', ['-r', 'exit(extension_loaded("pdo_sqlite") ? 0 : 1);']).status === 0;
const fixture = (driver) => readFileSync(new URL(`./fixtures/schema-1.2.0.${driver}.sql`, import.meta.url), 'utf8');
const statements = (sql) => sql.split('\n').filter((l) => !l.trimStart().startsWith('--')).join('\n').split(';').map((s) => s.trim()).filter(Boolean);

/** 直接存取資料庫（不經過主機）：SQLite 用 node:sqlite；MySQL 以 php 的 PDO。 */
function sqliteAccess(file) {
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
const MYSQL = { host: process.env.FD_DB_HOST ?? '127.0.0.1', name: process.env.FD_DB_NAME ?? '', user: process.env.FD_DB_USER ?? '', password: process.env.FD_DB_PASSWORD ?? '' };
const DSN = `mysql:host=${MYSQL.host};port=3306;dbname=${MYSQL.name};charset=utf8mb4`;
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

const VARIANTS = {
  node: {
    driver: 'sqlite',
    access: (dir) => sqliteAccess(join(dir, 'fleetdispatch.sqlite')),
    start: (dir, port) => spawn(process.execPath, ['docker/src/server.ts'], {
      env: { ...process.env, FD_DATA_DIR: dir, FD_HOST: '127.0.0.1', FD_PORT: String(port), FD_SETUP_TOKEN: SETUP }, stdio: ['ignore', 'pipe', 'pipe'],
    }),
  },
  php: { driver: 'sqlite', access: (dir) => sqliteAccess(join(dir, 'fleetdispatch.sqlite')), start: (dir, port) => startPhp(dir, port, `['dsn' => 'sqlite:${join(dir, 'fleetdispatch.sqlite')}']`) },
  mysql: { driver: 'mysql', access: mysqlAccess, start: (dir, port) => startPhp(dir, port, `['dsn' => '${DSN}', 'user' => '${MYSQL.user}', 'password' => '${MYSQL.password}']`) },
};
function startPhp(dir, port, db, workers = 1) {
  const config = join(dir, 'config.php');
  writeFileSync(config, `<?php\nreturn ['setup_token' => '${SETUP}', 'db' => ${db}, 'admin_path' => '/admin'];\n`);
  return spawn('php', ['-S', `127.0.0.1:${port}`, 'php/public/index.php'], { env: { ...process.env, FD_PHP_CONFIG: config, ...(workers > 1 ? { PHP_CLI_SERVER_WORKERS: String(workers) } : {}) },
    // 多個工作程序時自成一個程序群組：PHP 8.1 結束主程序時不會一起結束工作程序，要整組停止
    stdio: ['ignore', 'pipe', 'pipe'], detached: workers > 1,
  });
}

async function withServer(variant, dir, fn) {
  const port = 21000 + Math.floor(Math.random() * 400);
  const child = VARIANTS[variant].start(dir, port);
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
  try {
    let info = null;
    for (let i = 0; i < 100 && info === null; i++) {
      info = await call('GET', 'info').then((r) => (r.status === 200 ? r.json : null), () => null);
      if (info === null) await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(info, '主機沒有啟動：' + log);
    return await fn(call, info, () => log);
  } finally {
    const done = new Promise((r) => child.once('exit', r));
    child.kill('SIGTERM');
    await done;
  }
}

for (const [variant, { driver, access }] of Object.entries(VARIANTS)) {
  const skip = !only.includes(variant) ? `FD_LOCAL_VARIANTS=${only.join(',')}` : variant !== 'node' && !hasPhp ? '沒有 php 或 pdo_sqlite' : false;
  for (const interrupted of [false, true]) {
    test(`1.2.0 的資料庫升級到目前版本（${variant}${interrupted ? '，升級中斷後重新啟動' : ''}）`, { skip }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'fd-mig3-'));
      try {
        const db = access(dir);
        if (driver === 'mysql') {
          assert.match(MYSQL.name, /migrate|test/, 'FD_DB_NAME 必須是測試專用的資料庫（名稱含 migrate 或 test）');
          const tables = db.all('SHOW TABLES').map((r) => Object.values(r)[0]);
          if (tables.length) db.exec(tables.map((t) => [`DROP TABLE ${t}`]));
        }
        db.exec(statements(fixture(driver)).map((sql) => [sql]));
        const now = Date.now();
        const t = now / 1000 - APPLE - 3600;
        const token = 'v'.repeat(43);
        const admin = uuid(), vehicleId = uuid();
        const vehicle = { entityUUID: vehicleId, plateNumber: 'MIG-0003', vehicleType: 'car', brand: 'Toyota', lastModifiedAt: t };
        db.exec([
          ...[['schema', '3'], ['seq', '1'], ['serverId', uuid()], ['name', '1.2 的主機'], ['createdAt', String(now)], ...(driver === 'sqlite' ? [['guard', '0']] : [])]
            .map((kv) => ['INSERT INTO fd_meta (k, v) VALUES (?, ?)', kv]),
          [`INSERT INTO fd_devices (device_id, name, platform, role, token_hash, token_expires_at, paired_at, last_seen_at, identity) VALUES (?, '管理員的手機', 'ios', 'admin', ?, ?, ?, ?, ?)`,
            [admin, createHash('sha256').update(token).digest('hex'), now + 86400000, now, now, uuid()]],
          [`INSERT INTO fd_records (entity, id, seq, modified_at, deleted, payload, vehicle_plate, created_by, updated_by, updated_at, revision) VALUES ('vehicle', ?, 1, ?, 0, ?, 'MIG-0003', 'X', ?, ?, 7)`,
            [vehicleId, t, JSON.stringify(vehicle), admin, now]],
          [`INSERT INTO fd_audit (at, device_id, device_name, entity, entity_id, operation, summary) VALUES (?, ?, '管理員的手機', 'vehicle', ?, 'create', ?)`, [now, admin, vehicleId, JSON.stringify(vehicle)]],
          [`INSERT INTO fd_record_history (at, entity, entity_id, operation, source, after_json, seq, revision) VALUES (?, 'vehicle', ?, 'create', 'app', ?, 1, 7)`, [now, vehicleId, JSON.stringify(vehicle)]],
        ]);
        if (interrupted) {
          const text = driver === 'mysql' ? 'VARCHAR(40) NULL' : 'TEXT';
          db.exec([[`ALTER TABLE fd_devices ADD COLUMN client_version ${text}`], [driver === 'mysql'
            ? 'CREATE TABLE fd_recovery_codes (code_hash VARCHAR(64) NOT NULL, created_at BIGINT NOT NULL, used_at BIGINT NULL, PRIMARY KEY (code_hash))'
            : 'CREATE TABLE fd_recovery_codes (code_hash TEXT PRIMARY KEY, created_at INTEGER NOT NULL, used_at INTEGER)']]);
        }

        await withServer(variant, dir, async (call, info) => {
          assert.equal(info.schemaVersion, 4);
          assert.equal(info.name, '1.2 的主機');
          const devices = await call('GET', 'admin/devices', token);
          assert.equal(devices.status, 200, '舊的登入仍可使用：' + JSON.stringify(devices.json));
          assert.deepEqual([devices.json.devices[0].client, devices.json.devices[0].compatibility, devices.json.devices[0].lastSyncAt], [null, 'unknown', null]);
          const snap = (await call('GET', 'snapshot', token)).json;
          assert.deepEqual(snap.snapshot.vehicles, [vehicle]);
          assert.equal(snap.revisions[`vehicle:${vehicleId}`], 7);
          const audit = (await call('GET', 'admin/audit', token)).json.entries;
          assert.deepEqual([audit.length, audit[0].entityId, audit[0].summary], [1, vehicleId, JSON.stringify(vehicle)]);
          assert.equal((await call('GET', `admin/history?entity=vehicle&id=${vehicleId}`, token)).json.entries.length, 1);
          const payload = { ...vehicle, brand: 'Honda', lastModifiedAt: now / 1000 - APPLE - 1 };
          const w = await call('POST', 'events', token, { events: [{ id: uuid(), timestamp: payload.lastModifiedAt, actor: 'x', entity: 'vehicle', operation: 'update', entityID: vehicleId, payloadJSON: JSON.stringify(payload), expectedRevision: 7 }] });
          assert.deepEqual([w.json.results[0].status, w.json.results[0].revision], ['applied', 8]);
        });
        assert.deepEqual(db.all('SELECT outcome FROM fd_audit ORDER BY id').map((r) => r.outcome), ['ok', 'ok']);
        assert.equal(db.all('SELECT * FROM fd_totp').length + db.all('SELECT * FROM fd_recovery_codes').length, 0);
        const backups = () => readdirSync(dir).filter((f) => f.includes('.before-v4-') && f.endsWith('.bak'));
        if (driver === 'sqlite') {
          assert.equal(backups().length, 1);
          const old = sqliteAccess(join(dir, backups()[0]));
          assert.equal(old.all(`SELECT v FROM fd_meta WHERE k = 'schema'`)[0].v, '3');
          assert.equal(JSON.parse(old.all('SELECT payload FROM fd_records')[0].payload).brand, 'Toyota');
        }
        // 再次啟動：不重複遷移、不再備份
        await withServer(variant, dir, async (call, info, log) => {
          assert.equal(info.schemaVersion, 4);
          assert.equal((await call('GET', 'snapshot', token)).json.revisions[`vehicle:${vehicleId}`], 8);
          assert.doesNotMatch(log(), /升級到/);
        });
        if (driver === 'sqlite') assert.equal(backups().length, 1);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
}

/** 清空並建立 1.2.0 的資料表與一位管理員（回傳他的權杖）。 */
function seed(db, driver) {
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

for (const variant of ['php', 'mysql']) {
  const { driver, access } = VARIANTS[variant];
  const skip = !only.includes(variant) ? `FD_LOCAL_VARIANTS=${only.join(',')}` : !hasPhp ? '沒有 php 或 pdo_sqlite' : false;
  test(`升級資料表時同時進來的請求都成功，只備份一次而且備份完整（${variant}）`, { skip }, async () => {
    for (let round = 0; round < 3; round++) {
      const dir = mkdtempSync(join(tmpdir(), 'fd-mig-par-'));
      try {
        const db = access(dir);
        const token = seed(db, driver);
        const port = 21500 + Math.floor(Math.random() * 400);
        const dsn = driver === 'mysql' ? `['dsn' => '${DSN}', 'user' => '${MYSQL.user}', 'password' => '${MYSQL.password}']` : `['dsn' => 'sqlite:${join(dir, 'fleetdispatch.sqlite')}']`;
        const child = startPhp(dir, port, dsn, 8);
        let log = '';
        child.stderr.on('data', (d) => (log += d));
        child.stdout.on('data', (d) => (log += d));
        try {
          // 只等連接埠開啟，不先送請求：第一批請求就是同時送出的這些
          for (let i = 0; i < 100; i++) {
            if (await new Promise((r) => { const s = connect(port, '127.0.0.1', () => { s.destroy(); r(true); }); s.on('error', () => r(false)); })) break;
            await new Promise((r) => setTimeout(r, 50));
          }
          const results = await Promise.all(Array.from({ length: 24 }, (_, i) => fetch(`http://127.0.0.1:${port}/api/v1/${i % 2 ? 'snapshot' : 'info'}`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.status)));
          assert.deepEqual(results, Array(24).fill(200), log);
        } finally {
          const done = new Promise((r) => child.once('exit', r));
          process.kill(-child.pid, 'SIGKILL');
          await done;
        }
        assert.equal(db.all(`SELECT v FROM fd_meta WHERE k = 'schema'`)[0].v, '4');
        if (driver === 'sqlite') {
          const files = readdirSync(dir).filter((f) => /before-v4|upgrade/.test(f));
          assert.equal(files.length, 1, files.join('、'));
          assert.match(files[0], /\.bak$/);
          const old = sqliteAccess(join(dir, files[0]));
          assert.equal(old.all('PRAGMA integrity_check')[0].integrity_check, 'ok');
          assert.equal(old.all(`SELECT v FROM fd_meta WHERE k = 'schema'`)[0].v, '3');
          assert.equal(old.all('SELECT * FROM fd_devices').length, 1);
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });
}

test('升級資料表時同時進來的請求都成功（Workers／Node 共用的程式，多個執行環境）', { skip: !only.includes('node') && 'FD_LOCAL_VARIANTS 沒有 node' }, async () => {
  const { Repo } = await import('../core/src/db.ts');
  const dir = mkdtempSync(join(tmpdir(), 'fd-mig-iso-'));
  try {
    const file = join(dir, 'fleetdispatch.sqlite');
    seed(sqliteAccess(file), 'sqlite');
    /** 與 D1 相同：每個操作都是非同步，batch 是一個交易；每個執行環境有自己的連線。 */
    const isolate = () => {
      const db = new DatabaseSync(file, { timeout: 5000 });
      db.exec('PRAGMA busy_timeout = 5000');
      const later = () => new Promise((r) => setImmediate(r));
      return {
        all: async (sql, p = []) => (await later(), db.prepare(sql).all(...p)),
        first: async (sql, p = []) => (await later(), db.prepare(sql).get(...p) ?? null),
        run: async (sql, p = []) => (await later(), { changes: Number(db.prepare(sql).run(...p).changes) }),
        batch: async (list) => {
          await later();
          db.exec('BEGIN IMMEDIATE');
          try {
            const out = list.map((s) => ({ changes: Number(db.prepare(s.sql).run(...(s.params ?? [])).changes) }));
            db.exec('COMMIT');
            return out;
          } catch (e) {
            db.exec('ROLLBACK');
            throw e;
          }
        },
        close: () => db.close(),
      };
    };
    const isolates = Array.from({ length: 6 }, isolate);
    await Promise.all(isolates.map((db) => new Repo(db).init('x', Date.now())));
    assert.equal(await new Repo(isolates[0]).schemaVersion(), 4);
    isolates.forEach((db) => db.close());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const variant of ['node', 'php']) {
  const skip = !only.includes(variant) ? `FD_LOCAL_VARIANTS=${only.join(',')}` : variant === 'php' && !hasPhp ? '沒有 php 或 pdo_sqlite' : false;
  test(`裝置活動寫不進去時，已經套用的事件照常回報成功（${variant}）`, { skip }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fd-activity-'));
    try {
      const db = VARIANTS[variant].access(dir);
      const token = seed(db, 'sqlite');
      await withServer(variant, dir, async (call) => {
        db.exec([[`CREATE TRIGGER fail_activity BEFORE UPDATE OF last_write_at, last_sync_at ON fd_devices BEGIN SELECT RAISE(ABORT, 'test'); END`]]);
        const id = uuid();
        const t = Date.now() / 1000 - APPLE - 1;
        const r = await call('POST', 'events', token, { events: [{ id: uuid(), timestamp: t, actor: 'x', entity: 'part', operation: 'create', entityID: id, payloadJSON: JSON.stringify({ entityUUID: id, name: '機油', lastModifiedAt: t }) }] });
        assert.deepEqual([r.status, r.json.results?.[0].status], [200, 'applied'], JSON.stringify(r.json));
        assert.equal((await call('GET', 'snapshot', token)).json.snapshot.parts.length, 1);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

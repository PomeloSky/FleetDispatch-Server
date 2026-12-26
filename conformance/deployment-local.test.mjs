// 部署與維護（1.3.0）：升級預檢（只讀取）、拒絕較新的資料庫、只接受 HTTPS 與連線提醒、維護指令的稽核、設定碼的檔案。
//
//   node --test conformance/deployment-local.test.mjs（Docker／Node、PHP＋SQLite；MySQL 的參數見 local-hosts.mjs）

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { DSN, hasPhp, MYSQL, only, seed, SETUP, sqliteAccess, VARIANTS, withServer } from './local-hosts.mjs';

const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const tool = (dir, args, env = {}) => spawnSync(process.execPath, ['docker/src/admin-tools.ts', ...args], { env: { ...process.env, FD_DATA_DIR: dir, ...env }, encoding: 'utf8' });

/** 執行升級預檢，回傳 { status, report, text }。 */
function precheck(variant, dir) {
  const run = (args) => {
    if (variant === 'node') return tool(dir, ['precheck', ...args]);
    const db = variant === 'mysql' ? `['dsn' => '${DSN}', 'user' => '${MYSQL.user}', 'password' => '${MYSQL.password}']` : `['dsn' => 'sqlite:${join(dir, 'fleetdispatch.sqlite')}']`;
    const config = join(tmpdir(), `fd-precheck-${process.pid}.php`);
    writeFileSync(config, `<?php return ['setup_token' => '${SETUP}', 'db' => ${db}];`);
    try {
      return spawnSync('php', ['php/bin/upgrade-check.php', config, ...args], { encoding: 'utf8' });
    } finally {
      rmSync(config);
    }
  };
  const json = run(['--json']);
  const text = run([]);
  assert.equal(json.status, text.status, json.stderr + text.stderr);
  assert.notEqual(json.status, 1, json.stderr);
  return { status: json.status, report: JSON.parse(json.stdout), text: text.stdout };
}
const codes = (r) => r.items.map((i) => i.code);
const mode = (...path) => (statSync(join(...path)).mode & 0o777).toString(8);
/** 資料庫、備份與設定碼的權限（檔名 → 八進位）。 */
const modes = (dir) => Object.fromEntries(readdirSync(dir).filter((f) => f.startsWith('fleetdispatch.') && !f.endsWith('.permissions-warning')).map((f) => [f, mode(dir, f)]));

for (const [variant, { driver, access }] of Object.entries(VARIANTS)) {
  const skip = !only.includes(variant) ? `FD_LOCAL_VARIANTS=${only.join(',')}` : variant !== 'node' && !hasPhp ? '沒有 php 或 pdo_sqlite' : false;
  const temporary = (name, fn) => test(`${name}（${variant}）`, { skip }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fd-deploy-'));
    try {
      await fn(dir, access(dir));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  temporary('升級預檢列出版本、遷移、備份與不相容的項目，不寫入任何資料', async (dir, db) => {
    if (driver === 'sqlite') {
      const empty = precheck(variant, dir);
      assert.deepEqual([empty.status, empty.report.schemaVersion, codes(empty.report)], [0, null, ['new-install']]);
      assert.deepEqual(readdirSync(dir), [], '沒有建立任何檔案');
    }
    seed(db, driver);
    db.exec([[`INSERT INTO fd_records (entity, id, seq, modified_at, deleted, payload, created_by, updated_by, updated_at, revision) VALUES ('part', 'X', 1, 1, 0, '{壞掉', 'X', 'X', 1, 1)`]]);
    const snapshot = () => (driver === 'sqlite'
      ? readdirSync(dir).filter((f) => !/-(shm|wal)$/.test(f)).map((f) => [f, createHash('sha256').update(readFileSync(join(dir, f))).digest('hex')])
      : db.all('SHOW TABLES').flatMap((r) => Object.values(r)).map((t) => [t, db.all(`SELECT * FROM ${t}`), Object.values(db.all(`SHOW CREATE TABLE ${t}`)[0])]));
    const before = snapshot();
    const { status, report, text } = precheck(variant, dir);
    assert.equal(status, 0, text);
    assert.deepEqual([report.schemaVersion, report.targetSchemaVersion, report.pending.map((p) => p.to), report.ok], [3, 4, [4], true]);
    assert.deepEqual(report.counts, { records: 1, devices: 1, audit: 0, history: 0 });
    assert.deepEqual(codes(report), ['corrupt-records', driver === 'mysql' ? 'backup-manual' : 'backup-automatic']);
    assert.match(text, /資料表版本：3 → 4[\s\S]*結果：可以升級。/);
    // 升級到一半
    db.exec([[`ALTER TABLE fd_devices ADD COLUMN client_version ${driver === 'mysql' ? 'VARCHAR(40) NULL' : 'TEXT'}`]]);
    assert.ok(codes(precheck(variant, dir).report).includes('partial-upgrade'));
    db.exec([['ALTER TABLE fd_devices DROP COLUMN client_version']]);
    // 更早的版本：列出每一步
    db.exec([[`UPDATE fd_meta SET v = '2' WHERE k = 'schema'`]]);
    assert.deepEqual(precheck(variant, dir).report.pending.map((p) => p.to), [3, 4]);
    db.exec([[`UPDATE fd_meta SET v = '3' WHERE k = 'schema'`]]);
    if (driver === 'mysql') assert.deepEqual(snapshot(), before);
    else assert.deepEqual(snapshot().map(([f]) => f), before.map(([f]) => f), '沒有建立備份或其他檔案');
    // 升級之後：沒有要執行的遷移
    await withServer(variant, dir, async () => {});
    const done = precheck(variant, dir).report;
    assert.deepEqual([done.schemaVersion, done.pending, codes(done)], [4, [], ['corrupt-records']]);
  });

  temporary('較新的程式建立的資料庫：預檢指出不能升級，主機拒絕執行而且不修改資料庫', async (dir, db) => {
    const token = seed(db, driver);
    db.exec([[`UPDATE fd_meta SET v = '99' WHERE k = 'schema'`]]);
    const { status, report } = precheck(variant, dir);
    assert.deepEqual([status, report.ok, report.pending, codes(report)[0]], [2, false, [], 'schema-newer']);
    await withServer(variant, dir, async (call, error) => {
      assert.match(error.error.message, /較新版本的程式/);
      assert.equal((await call('GET', 'snapshot', token)).status, 500);
    }, { status: 500 });
    assert.equal(db.all(`SELECT v FROM fd_meta WHERE k = 'schema'`)[0].v, '99');
    assert.equal(db.all('SELECT * FROM fd_devices')[0].last_sync_at, undefined, '沒有遷移');
    if (driver === 'sqlite') assert.equal(readdirSync(dir).filter((f) => f.endsWith('.bak')).length, 0);
  });

  temporary('沒有加密或沒有設定反向代理時提醒；內部網路也要 HTTPS', async (dir, db) => {
    const token = seed(db, driver);
    const issues = (r) => r.json.issues.map((i) => i.code).filter((c) => /^(insecure|proxy)/.test(c));
    await withServer(variant, dir, async (_call, _info, _log, raw) => {
      const get = (headers) => raw('admin/health', { ...bearer(token), ...headers });
      const local = await get({});
      assert.deepEqual([local.status, issues(local), local.json.security.https, local.json.security.requireHttps], [200, [], false, false]);
      for (const host of ['192.168.1.20:8080', '10.0.0.5', 'nas.local', 'fleet.example.com', '127.0.0.1.example.com']) {
        assert.deepEqual(issues(await get({ Host: host })), ['insecure-transport'], host);
      }
      const proxied = await get({ Host: 'fleet.example.com', 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '203.0.113.9' });
      assert.deepEqual([issues(proxied), proxied.json.security.https], [['proxy-untrusted'], true]);
    });
    await withServer(variant, dir, async (_call, _info, _log, raw) => {
      assert.deepEqual(issues(await raw('admin/health', { ...bearer(token), Host: 'fleet.example.com', 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '203.0.113.9' })), []);
    }, { env: { FD_TRUST_PROXY: '1' }, php: `'trust_proxy' => 1` });
  });

  temporary('只接受 HTTPS：沒有加密的請求不處理，連線資訊仍可讀取', async (dir, db) => {
    const token = seed(db, driver);
    await withServer(variant, dir, async (call, info, _log, raw) => {
      assert.equal(info.setupRequired, false);
      for (const [method, path, body] of [['GET', 'session'], ['GET', 'snapshot'], ['POST', 'pair', { code: SETUP }], ['POST', 'events', { events: [] }]]) {
        const r = await call(method, path, token, body);
        assert.deepEqual([r.status, r.json.error?.code], [403, 'https_required'], path);
      }
      assert.equal((await raw('session', { ...bearer(token), Host: '192.168.1.20' })).status, 403, '內部網路也一樣');
      for (const p of ['../../admin', '../../admin/app.js']) {
        const page = await raw(p, { Accept: 'text/html' }, true);
        assert.equal(page.status, 403, p);
        assert.doesNotMatch(page.text, /<script|function/);
        assert.equal((await raw(p, { Accept: 'text/html', 'X-Forwarded-Proto': 'https' }, true)).status, 200, p);
      }
      const ok = await raw('admin/health', { ...bearer(token), 'X-Forwarded-Proto': 'https' });
      assert.deepEqual([ok.status, ok.json.security.requireHttps], [200, true]);
    }, { env: { FD_REQUIRE_HTTPS: '1' }, php: `'require_https' => 1` });
    assert.equal(db.all('SELECT * FROM fd_attempts').length, 0, '被拒絕的配對不算輸入錯誤');
  });
}

const sqliteOnly = Object.entries(VARIANTS).filter(([, v]) => v.driver === 'sqlite');
for (const [variant, { access }] of sqliteOnly) {
  const skip = !only.includes(variant) ? `FD_LOCAL_VARIANTS=${only.join(',')}` : variant !== 'node' && !hasPhp ? '沒有 php 或 pdo_sqlite' : false;
  test(`主機健康在大量車趟（車輛比車趟晚建立）時仍然很快（${variant}）`, { skip }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fd-many-'));
    try {
      const db = access(dir);
      const token = seed(db, 'sqlite');
      const insert = (entity, from, count, plate) => [`WITH RECURSIVE n(i) AS (SELECT ${from} UNION ALL SELECT i + 1 FROM n WHERE i < ${from + count - 1})
        INSERT INTO fd_records (entity, id, seq, modified_at, deleted, payload, vehicle_plate, created_by, updated_by, updated_at, revision)
        SELECT '${entity}', '${entity}-' || i, i, 1, 0, '{}', ${plate}, 'X', 'X', 1, 1 FROM n`];
      db.exec([insert('trip', 1, 20000, `'P-' || (i % 21)`), insert('vehicle', 30000, 20, `'P-' || (i - 30000)`)]);
      await withServer(variant, dir, async (call) => {
        await call('GET', 'info');
        const started = Date.now();
        const health = (await call('GET', 'admin/health', token)).json;
        const ms = Date.now() - started;
        assert.equal(health.issues.find((i) => i.code === 'orphan-records').count, 952, '沒有對應車輛的車趟');
        assert.ok(ms < 1000, `${ms} ms`);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

for (const variant of ['node', 'php']) {
  const skip = !only.includes(variant) ? `FD_LOCAL_VARIANTS=${only.join(',')}` : variant === 'php' && !hasPhp ? '沒有 php 或 pdo_sqlite' : false;
  test(`資料庫、-wal、-shm 與備份只有執行主機的帳號可以讀寫；升級時收緊以前的檔案（${variant}）`, { skip }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fd-private-'));
    const before = process.umask(0o022);
    try {
      const all = (expected) => {
        const found = modes(dir);
        assert.ok(Object.keys(found).length >= expected, JSON.stringify(found));
        assert.deepEqual([...new Set(Object.values(found))], ['600'], JSON.stringify(found));
      };
      const reader = () => sqliteAccess(join(dir, 'fleetdispatch.sqlite'));
      // 新安裝
      await withServer(variant, dir, async () => all(1));
      for (const f of readdirSync(dir).filter((n) => n.startsWith('fleetdispatch.'))) rmSync(join(dir, f));
      // 1.2.0 的資料庫與以前的備份是 0644：啟動後都收緊，升級前的備份也是；主機照常讀寫
      const token = seed(reader(), 'sqlite');
      writeFileSync(join(dir, 'fleetdispatch.sqlite.before-v3-2026-11-01T00-00-00Z.bak'), 'x');
      assert.deepEqual([...new Set(Object.values(modes(dir)))], ['644']);
      await withServer(variant, dir, async (call) => {
        assert.equal((await call('POST', 'admin/pairing-codes', token, { role: 'viewer' })).status, 200);
        all(3);
      });
      assert.equal(readdirSync(dir).filter((f) => f.endsWith('.bak')).length, 2);
      if (variant !== 'node') return;

      mkdirSync(join(dir, 'backups'));
      writeFileSync(join(dir, 'backups', 'fleetdispatch-20261101-000000.sqlite'), 'x');
      const run = tool(dir, ['backup']);
      assert.equal(run.status, 0, run.stderr);
      assert.equal(mode(dir, 'backups'), '700');
      const files = readdirSync(join(dir, 'backups'));
      assert.deepEqual(files.map((f) => mode(dir, 'backups', f)), ['600', '600']);
      // 從別處複製進來、權限較寬的備份：還原後的資料庫與另存的檔案也是 0600
      const [file] = files.filter((f) => !f.includes('20261101'));
      chmodSync(join(dir, 'backups', file), 0o644);
      const restored = tool(dir, ['restore', `backups/${file}`]);
      assert.equal(restored.status, 0, restored.stderr);
      all(3);
      await withServer(variant, dir, async (call) => assert.equal((await call('GET', 'session', token)).status, 200));
    } finally {
      process.umask(before);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // 以沒有擁有權、但可以寫入的帳號執行：與不支援修改權限的檔案系統相同，chmod 會失敗
  const root = process.getuid?.() === 0;
  test(`不能修改檔案權限時只警告，主機照常執行（${variant}）`, { skip: skip || (!root && '需要以 root 執行測試') }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fd-chmod-'));
    try {
      const token = seed(sqliteAccess(join(dir, 'fleetdispatch.sqlite')), 'sqlite');
      chmodSync(dir, 0o777);
      chmodSync(join(dir, 'fleetdispatch.sqlite'), 0o666);
      const config = join(dir, 'config.php');
      writeFileSync(config, `<?php\nreturn ['setup_token' => '${SETUP}', 'db' => ['dsn' => 'sqlite:${join(dir, 'fleetdispatch.sqlite')}']];\n`);
      const start = (_, port) => (variant === 'node'
        ? spawn(process.execPath, ['docker/src/server.ts'], { uid: 1000, gid: 1000, env: { ...process.env, FD_DATA_DIR: dir, FD_HOST: '127.0.0.1', FD_PORT: String(port), FD_SETUP_TOKEN: SETUP }, stdio: ['ignore', 'pipe', 'pipe'] })
        : spawn('php', ['-S', `127.0.0.1:${port}`, 'php/public/index.php'], { uid: 1000, gid: 1000, env: { ...process.env, FD_PHP_CONFIG: config }, stdio: ['ignore', 'pipe', 'pipe'] }));
      await withServer(variant, dir, async (call, info, log) => {
        assert.equal(info.schemaVersion, 4);
        for (let i = 0; i < 3; i++) assert.equal((await call('POST', 'admin/pairing-codes', token, { role: 'viewer' })).status, 200);
        assert.equal(log().split('不能限制').length - 1, 1, '只警告一次：' + log());
      }, { start });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('維護指令：主機還沒有收過請求時說明原因，不留下空的備份；沒有資料表的備份不能還原', { skip: !only.includes('node') && 'FD_LOCAL_VARIANTS 沒有 node' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fd-empty-'));
  try {
    writeFileSync(join(dir, 'fleetdispatch.sqlite'), '');
    for (const command of ['backup', 'reset-admins']) {
      const r = tool(dir, [command]);
      assert.deepEqual([r.status, /還沒有收過請求/.test(r.stderr), /no such table/.test(r.stderr)], [1, true, false], r.stderr);
    }
    assert.ok(!existsSync(join(dir, 'backups')));
    seed(sqliteAccess(join(dir, 'fleetdispatch.sqlite')), 'sqlite');
    writeFileSync(join(dir, 'empty.sqlite'), '');
    const r = tool(dir, ['restore', 'empty.sqlite']);
    assert.deepEqual([r.status, /沒有主機的資料表/.test(r.stderr)], [1, true], r.stderr);
    assert.equal(sqliteAccess(join(dir, 'fleetdispatch.sqlite')).all('SELECT * FROM fd_devices').length, 1, '原本的資料不受影響');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const nodeOnly = { skip: !only.includes('node') && 'FD_LOCAL_VARIANTS 沒有 node' };
test('維護指令（備份、還原、撤銷管理員）留下稽核；撤銷時一併刪除他們的配對碼', nodeOnly, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fd-tools-'));
  try {
    const db = VARIANTS.node.access(dir);
    const token = seed(db, 'sqlite');
    assert.equal(tool(dir, ['backup']).status, 0, '舊版本的資料庫也能備份');
    const [first] = readdirSync(join(dir, 'backups'));
    rmSync(join(dir, 'backups'), { recursive: true });
    await withServer('node', dir, async (call) => {
      assert.equal((await call('POST', 'admin/pairing-codes', token, { role: 'admin' })).status, 200);
    });
    const backup = tool(dir, ['backup']);
    assert.equal(backup.status, 0, backup.stderr);
    const [file] = readdirSync(join(dir, 'backups'));
    const reset = tool(dir, ['reset-admins']);
    assert.equal(reset.status, 0, reset.stderr);
    assert.equal(db.all('SELECT * FROM fd_pairing_codes').length, 0);
    const log = () => db.all(`SELECT operation, summary FROM fd_audit WHERE entity = 'server' ORDER BY id`).map((r) => [r.operation, JSON.parse(r.summary)]);
    assert.deepEqual(log(), [['backup', { file: first }], ['upgrade', { from: 3, to: 4 }], ['backup', { file }], ['reset-admins', { count: 1, codes: 1 }]]);
    const restore = tool(dir, ['restore', `backups/${file}`]);
    assert.equal(restore.status, 0, restore.stderr);
    assert.deepEqual(log(), [['backup', { file: first }], ['upgrade', { from: 3, to: 4 }], ['restore', { file }]], '還原到備份當時，再記下還原');
    assert.equal(db.all('SELECT * FROM fd_devices WHERE revoked_at IS NULL').length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('還原：主機還在執行時拒絕；主機不正常結束後，原本的資料仍完整保存', nodeOnly, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fd-restore-'));
  try {
    const db = VARIANTS.node.access(dir);
    seed(db, 'sqlite');
    assert.equal(tool(dir, ['backup']).status, 0);
    const [file] = readdirSync(join(dir, 'backups'));
    const port = 22900 + Math.floor(Math.random() * 90);
    const child = VARIANTS.node.start(dir, port);
    const exited = new Promise((r) => child.once('exit', r));
    for (let i = 0; i < 100 && !(await fetch(`http://127.0.0.1:${port}/api/v1/info`).then((r) => r.ok, () => false)); i++) await new Promise((r) => setTimeout(r, 100));
    db.exec([[`UPDATE fd_meta SET v = '最新的名稱' WHERE k = 'name'`]]);
    const running = tool(dir, ['restore', `backups/${file}`]);
    assert.deepEqual([running.status, /主機還在執行/.test(running.stderr)], [1, true], running.stdout + running.stderr);
    assert.equal(db.all(`SELECT v FROM fd_meta WHERE k = 'name'`)[0].v, '最新的名稱', '沒有還原');
    child.kill('SIGKILL');
    await exited;
    const done = tool(dir, ['restore', `backups/${file}`]);
    assert.equal(done.status, 0, done.stderr);
    const kept = readdirSync(dir).filter((f) => f.startsWith('fleetdispatch.before-restore-'));
    assert.equal(kept.length, 1);
    assert.deepEqual(sqliteAccess(join(dir, kept[0])).all(`SELECT v FROM fd_meta WHERE k IN ('name', 'schema') ORDER BY k`).map((r) => r.v), ['最新的名稱', '4']);
    assert.equal(db.all(`SELECT v FROM fd_meta WHERE k = 'schema'`)[0].v, '3');
    assert.deepEqual(db.all(`SELECT operation FROM fd_audit`).map((r) => r.operation), ['restore'], '還原舊版本的備份也有紀錄');
    // 目前的資料庫已經損毀時仍可還原
    writeFileSync(join(dir, 'fleetdispatch.sqlite'), 'x'.repeat(5000));
    const damaged = tool(dir, ['restore', `backups/${file}`]);
    assert.equal(damaged.status, 0, damaged.stderr);
    assert.equal(db.all('PRAGMA integrity_check')[0].integrity_check, 'ok');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('設定碼可以放在檔案（FD_SETUP_TOKEN_FILE）；讀不到或太短時不啟動', nodeOnly, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fd-secret-'));
  try {
    const file = join(dir, 'secret');
    writeFileSync(file, 'token-from-a-file-0123\n');
    await withServer('node', join(dir, 'data'), async (call, _info, log) => {
      assert.equal((await call('POST', 'pair', null, { code: 'token-from-a-file-0123', deviceId: crypto.randomUUID().toUpperCase(), deviceName: '手機', platform: 'ios' })).status, 200);
      assert.doesNotMatch(log(), /token-from-a-file/);
    }, { env: { FD_SETUP_TOKEN: '', FD_SETUP_TOKEN_FILE: file } });
    // 範例檔的說明文字不能當成設定碼
    await withServer('node', join(dir, 'example'), async (call) => {
      const example = '請換成至少 16 個字元的隨機字串';
      assert.equal((await call('POST', 'pair', null, { code: example, deviceId: crypto.randomUUID().toUpperCase(), deviceName: '猜測', platform: 'ios' })).status, 401);
      const own = readFileSync(join(dir, 'example', 'setup-token.txt'), 'utf8').trim();
      assert.equal((await call('POST', 'pair', null, { code: own, deviceId: crypto.randomUUID().toUpperCase(), deviceName: '手機', platform: 'ios' })).status, 200);
    }, { env: { FD_SETUP_TOKEN: '請換成至少 16 個字元的隨機字串' } });
    const both = spawnSync(process.execPath, ['docker/src/server.ts'], { env: { ...process.env, FD_DATA_DIR: join(dir, 'y'), FD_PORT: '0', FD_SETUP_TOKEN: 'a'.repeat(20), FD_SETUP_TOKEN_FILE: file }, encoding: 'utf8', timeout: 10000 });
    assert.equal(both.status, 1, '兩種設定同時存在');
    for (const [path, content] of [[join(dir, 'missing'), null], [file, 'short']]) {
      if (content) writeFileSync(file, content);
      const r = spawnSync(process.execPath, ['docker/src/server.ts'], { env: { ...process.env, FD_DATA_DIR: join(dir, 'x'), FD_PORT: '0', FD_SETUP_TOKEN: '', FD_SETUP_TOKEN_FILE: path }, encoding: 'utf8', timeout: 10000 });
      assert.equal(r.status, 1, r.stdout + r.stderr);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

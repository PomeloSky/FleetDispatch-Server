// Cloudflare D1（wrangler 本機模式）：1.2.0 的資料庫先執行升級預檢，再以目前版本啟動，確認資料、登入與稽核不變。
//
//   node --test conformance/migration-d1.test.mjs（需要先 npm ci；只用本機的暫存資料夾，不連 Cloudflare）

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { fixture, uuid } from './local-hosts.mjs';
import { totpAt } from './two-step-suite.mjs';

const env = { ...process.env, WRANGLER_SEND_METRICS: 'false' };
const CONFIG = ['--config', 'cloudflare/wrangler.toml'];

test('D1：1.2.0 的資料庫升級到目前版本；升級預檢只讀取', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fd-d1-'));
  const store = join(dir, 'd1');
  const local = ['--local', '--persist-to', store];
  const execute = (...args) => {
    const r = spawnSync('npx', ['wrangler', 'd1', 'execute', 'DB', ...CONFIG, ...local, '--yes', '--json', ...args], { env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    return JSON.parse(r.stdout.slice(r.stdout.indexOf('[')))[0].results;
  };
  const precheck = () => spawnSync(process.execPath, ['scripts/precheck-d1.mjs', ...local, '--json'], { env, encoding: 'utf8' });
  let child;
  try {
    const now = Date.now();
    const token = 'd'.repeat(43);
    const vehicleId = uuid();
    const vehicle = JSON.stringify({ entityUUID: vehicleId, plateNumber: 'D1-0003', vehicleType: 'car', brand: 'Toyota', lastModifiedAt: 1 });
    const file = join(dir, 'seed.sql');
    writeFileSync(file, `${fixture('sqlite')}
INSERT INTO fd_meta (k, v) VALUES ('schema', '3'), ('seq', '1'), ('serverId', '${uuid()}'), ('name', '1.2 的主機'), ('createdAt', '${now}'), ('guard', '0');
INSERT INTO fd_devices (device_id, name, platform, role, token_hash, token_expires_at, paired_at, last_seen_at, identity)
  VALUES ('${uuid()}', '管理員的手機', 'ios', 'admin', '${createHash('sha256').update(token).digest('hex')}', ${now + 86400000}, ${now}, ${now}, '${uuid()}');
INSERT INTO fd_records (entity, id, seq, modified_at, deleted, payload, vehicle_plate, created_by, updated_by, updated_at, revision)
  VALUES ('vehicle', '${vehicleId}', 1, 1, 0, '${vehicle}', 'D1-0003', 'X', 'X', ${now}, 7);
`);
    execute('--file', file);
    const check = precheck();
    assert.equal(check.status, 0, check.stderr);
    const report = JSON.parse(check.stdout);
    assert.deepEqual([report.schemaVersion, report.pending.map((p) => p.to), report.counts.records, report.items.map((i) => i.code)], [3, [4], 1, ['backup-manual']]);
    assert.equal(execute('--command', `SELECT v FROM fd_meta WHERE k = 'schema'`)[0].v, '3', '預檢沒有升級');

    const port = 19400 + Math.floor(Math.random() * 400);
    let log = '';
    child = spawn('npx', ['wrangler', 'dev', ...CONFIG, ...local, '--port', String(port), '--ip', '127.0.0.1', '--var', 'FD_SETUP_TOKEN:migration-d1-setup-token'], { env, detached: true });
    child.stdout.on('data', (d) => (log += d));
    child.stderr.on('data', (d) => (log += d));
    const get = async (path) => (await fetch(`http://127.0.0.1:${port}/api/v1/${path}`, { headers: { Authorization: `Bearer ${token}` } })).json();
    let info = null;
    for (let i = 0; i < 120 && info === null; i++) {
      info = await get('info').catch(() => null);
      if (info === null) await new Promise((r) => setTimeout(r, 500));
    }
    assert.ok(info, log);
    assert.deepEqual([info.schemaVersion, info.name, info.setupRequired], [4, '1.2 的主機', false]);
    const snap = await get('snapshot');
    assert.deepEqual([JSON.stringify(snap.snapshot.vehicles[0]), snap.revisions[`vehicle:${vehicleId}`]], [vehicle, 7]);
    assert.deepEqual((await get('admin/audit')).entries.map((e) => [e.operation, e.summary]), [['upgrade', '{"from":3,"to":4}']]);
    // 恢復碼的次數限制在同時送出很多請求時也準確
    const post = async (path, body) => (await fetch(`http://127.0.0.1:${port}/api/v1/admin/totp/${path}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
    const e = await post('authenticators', { label: '甲' });
    assert.equal((await post(`authenticators/${e.id}/confirm`, { totp: totpAt(e.secret, Date.now()) })).enabled, true);
    const burst = await Promise.all(Array.from({ length: 30 }, () => post('verify', { recoveryCode: 'AAAAA-AAAAA' })));
    assert.equal(burst.filter((r) => r.error.code === 'totp_invalid').length, 10);
  } finally {
    if (child) process.kill(-child.pid, 'SIGKILL');
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

// PHP＋MySQL／MariaDB 的升級（scripts/test-local.sh php-mysql 執行；會清空 FD_DB_NAME，名稱必須含 migrate 或 test）：
// - 以 1.1.0、1.2.0 的程式（FD_OLD_RELEASES，從 git 歷史取出）實際建立主機與資料，再換成目前版本；
// - 只有資料讀寫權限的帳號（FD_DB_DML_USER）：說明缺少的權限，依 docs/migration.md 手動補齊後可以完成；
// - 巢狀較深的內容不當成損壞。

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { APPLE, DSN, MYSQL, only, seed, SETUP, startPhp, statements, uuid, VARIANTS, withServer } from './local-hosts.mjs';

const OLD = process.env.FD_OLD_RELEASES ?? '';
const DML = process.env.FD_DB_DML_USER ?? '';
const enabled = only.includes('mysql');
const db = VARIANTS.mysql.access('');
const as = (user) => `['dsn' => '${DSN}', 'user' => '${user}', 'password' => '${MYSQL.password}']`;
const temporary = async (fn) => {
  const dir = mkdtempSync(join(tmpdir(), 'fd-up-'));
  try {
    await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

for (const version of ['1.1.0', '1.2.0']) {
  test(`${version} 建立的主機升級到目前版本：資料、配對、稽核與歷史都保留，可以繼續同步`, { skip: !enabled || !existsSync(join(OLD, version)) }, () => temporary(async (dir) => {
    assert.match(MYSQL.name, /migrate|test/);
    const tables = db.all('SHOW TABLES').map((r) => Object.values(r)[0]);
    if (tables.length) db.exec(tables.map((t) => [`DROP TABLE ${t}`]));
    const t = Date.now() / 1000 - APPLE - 1000;
    const vehicle = { entityUUID: uuid(), plateNumber: 'OLD-0001', vehicleType: 'car', fuelType: 'gas', brand: 'Toyota 豐田🚗', modelYear: 2020, vin: '', custodian: '', isElectric: false, lastModifiedAt: t };
    const driver = { entityUUID: uuid(), name: '王小明', licenseNumber: 'A123456789', phoneNumber: '0912-345-678', notes: '夜班', lastModifiedAt: t };
    const trip = { entityUUID: uuid(), startTime: t, odometerStart: 100.5, origin: '總公司', destinations: ['新竹'], mission: '送貨', driver: driver.name, driverEntityUUID: driver.entityUUID, isCompleted: false, vehiclePlateNumber: 'OLD-0001', lastModifiedAt: t + 1 };
    const event = (entity, p, operation = 'create') => ({ id: uuid(), timestamp: p.lastModifiedAt, actor: 'x', entity, operation, entityID: p.entityUUID, payloadJSON: JSON.stringify(p) });
    const old = {};
    await withServer('mysql', dir, async (call) => {
      const pair = async (code) => (await call('POST', 'pair', null, { code, deviceId: uuid(), deviceName: '手機', platform: 'ios' })).json.token;
      const code = async (body) => (await call('POST', 'admin/pairing-codes', old.admin, body)).json.code;
      old.admin = await pair(SETUP);
      old.driver = await pair(await code({ role: 'driver', driverBinding: { driverUuid: driver.entityUUID, driverName: driver.name } }));
      old.viewer = await pair(await code({ role: 'viewer' }));
      old.unused = await code({ role: 'viewer' });
      const r = await call('POST', 'events', old.admin, { events: [event('vehicle', vehicle), event('driver', driver), event('trip', trip), event('vehicle', { ...vehicle, brand: 'Honda', lastModifiedAt: t + 2 }, 'update')] });
      assert.deepEqual(r.json.results.map((x) => x.status), Array(4).fill('applied'));
      old.snapshots = await Promise.all(['admin', 'driver', 'viewer'].map(async (k) => (await call('GET', 'snapshot', old[k])).json.snapshot));
      old.devices = (await call('GET', 'admin/devices', old.admin)).json.devices.map((d) => [d.deviceId, d.role, d.driverBinding]);
    }, { start: (d, port) => startPhp(d, port, as(MYSQL.user), 1, '', join(OLD, version, 'php')) });
    // 大量的稽核紀錄：以自己連接自己的方式放大
    for (let i = 0; i < 12; i++) db.exec([[`INSERT INTO fd_audit (at, device_id, device_name, entity, entity_id, operation, summary) SELECT at, device_id, device_name, entity, entity_id, operation, summary FROM fd_audit`]]);
    const count = (table) => Number(db.all(`SELECT COUNT(*) AS n FROM ${table}`)[0].n);
    const audits = count('fd_audit');
    assert.ok(audits > 15000, String(audits));
    const history = version === '1.1.0' ? 0 : count('fd_record_history');

    await withServer('mysql', dir, async (call, info) => {
      assert.equal(info.schemaVersion, 4);
      const snapshots = await Promise.all(['admin', 'driver', 'viewer'].map(async (k) => (await call('GET', 'snapshot', old[k])).json.snapshot));
      // 1.3.0 起檢視者收到的駕駛人只有姓名與封存狀態；其他內容完全相同
      const plain = (s) => ({ ...s, drivers: s.drivers.length });
      assert.deepEqual(snapshots.map(plain), old.snapshots.map(plain));
      assert.deepEqual(snapshots[0].drivers, [driver]);
      assert.deepEqual((await call('GET', 'admin/devices', old.admin)).json.devices.map((d) => [d.deviceId, d.role, d.driverBinding]), old.devices);
      assert.equal((await call('POST', 'pair', null, { code: old.unused, deviceId: uuid(), deviceName: '升級後配對', platform: 'ios' })).status, 200, '升級前的配對碼仍可使用');
      const upgraded = (await call('GET', 'admin/audit?operation=upgrade', old.admin)).json.entries;
      assert.deepEqual(upgraded.map((e) => JSON.parse(e.summary)), [{ from: version === '1.1.0' ? 1 : 3, to: 4 }]);
      const w = await call('POST', 'events', old.driver, { events: [event('trip', { ...trip, mission: '改送台中', lastModifiedAt: t + 10 }, 'update')] });
      assert.deepEqual([w.json.results[0].status, w.json.results[0].revision], ['applied', 2]);
      const started = Date.now();
      const health = (await call('GET', 'admin/health', old.admin)).json;
      assert.ok(Date.now() - started < 2000);
      assert.deepEqual(health.issues.filter((i) => i.severity === 'error'), []);
    });
    assert.equal(count('fd_audit'), audits + 3, '升級、配對、修改各多一筆');
    if (version === '1.2.0') assert.equal(count('fd_record_history'), history + 1);
    else assert.equal(db.all(`SELECT COUNT(*) AS n FROM fd_audit WHERE entity = 'driver' AND summary != ''`)[0].n, 0, '1.1 稽核中駕駛人的個資已清除');
  }));
}

test('只有資料讀寫權限的帳號：說明缺少的權限；手動補齊欄位與資料表後，主機把版本更新為 4', { skip: !enabled || DML === '' }, () => temporary(async (dir) => {
  const token = seed(db, 'mysql');
  const options = { start: (d, port) => startPhp(d, port, as(DML)) };
  await withServer('mysql', dir, async (_call, error) => {
    assert.match(error.error.message, /CREATE、ALTER、INDEX/);
  }, { ...options, status: 500 });
  assert.equal(db.all(`SELECT v FROM fd_meta WHERE k = 'schema'`)[0].v, '3');
  const schema = statements(readFileSync(new URL('../php/schema/mysql.sql', import.meta.url), 'utf8'));
  db.exec([
    ...schema.filter((s) => /CREATE TABLE IF NOT EXISTS (fd_totp|fd_recovery_codes)\b/.test(s)).map((s) => [s]),
    [`ALTER TABLE fd_devices ADD COLUMN client_version VARCHAR(40) NULL, ADD COLUMN client_os VARCHAR(40) NULL, ADD COLUMN last_sync_at BIGINT NULL, ADD COLUMN last_write_at BIGINT NULL, ADD COLUMN mfa_at BIGINT NULL`],
    [`ALTER TABLE fd_audit ADD COLUMN outcome VARCHAR(16) NOT NULL DEFAULT 'ok', ADD KEY fd_audit_at (at)`],
  ]);
  await withServer('mysql', dir, async (call, info) => {
    assert.equal(info.schemaVersion, 4);
    // 主機接受的巢狀內容（最多約 64 層）不能被當成損壞
    const id = uuid();
    const nested = JSON.parse('['.repeat(50) + ']'.repeat(50));
    const p = { entityUUID: id, name: '巢狀', lastModifiedAt: Date.now() / 1000 - APPLE - 1, nested };
    const r = await call('POST', 'events', token, { events: [{ id: uuid(), timestamp: p.lastModifiedAt, actor: 'x', entity: 'part', operation: 'create', entityID: id, payloadJSON: JSON.stringify(p) }] });
    assert.equal(r.json.results[0].status, 'applied');
    assert.ok(!(await call('GET', 'admin/health', token)).json.issues.some((i) => i.code === 'corrupt-records'));
    db.exec([[`UPDATE fd_records SET payload = '{壞掉' WHERE id = ?`, [id]]]);
    assert.equal((await call('GET', 'admin/health', token)).json.issues.find((i) => i.code === 'corrupt-records').count, 1);
  }, options);
}));

// 主機管理（1.3.0；docs/protocol.md §7.9 起）相容性測試。由 api.test.mjs 在同一台主機、以已配對的管理員呼叫。

import assert from 'node:assert/strict';

export async function hostAdminSuite(t, h) {
  const { api, base, expectError, ev, uuid, nowApple, tokens } = h;
  const admin = tokens.admin;
  const CLIENT = 'X-FleetDispatch-Client';
  /** 以 App 的方式呼叫，帶（或不帶）版本標頭。 */
  const asApp = async (token, method, path, client, body) => {
    const headers = { Authorization: `Bearer ${token}` };
    if (client !== undefined) headers[CLIENT] = client;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${base}/api/v1/${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };
  const pair = async (role, deviceName, platform = 'ios') => {
    const code = await api('POST', 'admin/pairing-codes', { token: admin, body: { role } });
    const deviceId = uuid();
    const r = await api('POST', 'pair', { body: { code: code.json.code, deviceId, deviceName, platform } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    return { deviceId, token: r.json.token };
  };
  const device = async (id) => (await api('GET', 'admin/devices', { token: admin })).json.devices.find((d) => d.deviceId === id);

  await t.test('1.3.0 裝置活動：舊用戶端明示未知；App 回報版本後更新；換回舊版時改回未知', async () => {
    const d = await pair('admin', '活動測試');
    let row = await device(d.deviceId);
    assert.deepEqual([row.client, row.compatibility, row.lastSyncAt, row.lastWriteAt], [null, 'unknown', null, null]);

    // 沒有標頭的舊版 App：照舊運作，版本仍是未知，但記錄同步時間
    const before = Date.now();
    assert.equal((await asApp(d.token, 'GET', 'changes?since=0')).status, 200);
    row = await device(d.deviceId);
    assert.deepEqual([row.client, row.compatibility], [null, 'unknown']);
    assert.ok(row.lastSyncAt >= before - 60000 && row.lastSyncAt <= Date.now() + 60000);
    assert.equal(row.lastWriteAt, null);
    const firstSync = row.lastSyncAt;
    await asApp(d.token, 'GET', 'snapshot');
    assert.equal((await device(d.deviceId)).lastSyncAt, firstSync, '5 分鐘內不重複寫入');

    for (const [header, version, os, compat] of [
      ['app/8.2.0+21; ios/19.1', '8.2.0+21', 'ios 19.1', 'current'],
      ['app/8.1', '8.1', null, 'current'],
      ['app/8.0.0+19; android/16', '8.0.0+19', 'android 16', 'limited'],
      ['app/7.4+12', '7.4+12', null, 'unsupported'],
      ['app/10.0.1', '10.0.1', null, 'current'],
    ]) {
      assert.equal((await asApp(d.token, 'GET', 'session', header)).status, 200);
      row = await device(d.deviceId);
      assert.deepEqual([row.client, row.compatibility], [{ version, os }, compat], header);
    }
    // 格式不對：不影響請求，視為沒有回報
    for (const bad of ['app/8', 'FleetDispatch 8.2', 'app/8.2.0; <script>', 'app/8.2.0+21; ios/19.1; x', 'app/' + '8.'.repeat(60) + '2']) {
      assert.equal((await asApp(d.token, 'GET', 'session', 'app/8.2.0')).status, 200);
      assert.equal((await asApp(d.token, 'GET', 'session', bad)).status, 200, bad);
      row = await device(d.deviceId);
      assert.deepEqual([row.client, row.compatibility], [null, 'unknown'], bad);
    }

    // 寫入時間：只有真的套用時才更新；重送同一個事件不算
    const id = uuid();
    const event = ev('part', 'create', id, { entityUUID: id, name: '活動測試零件', lastModifiedAt: nowApple() });
    assert.equal((await asApp(d.token, 'POST', 'events', 'app/8.2.0', { events: [{ ...event, id: uuid(), entity: 'nope' }] })).json.results[0].status, 'rejected');
    assert.equal((await device(d.deviceId)).lastWriteAt, null);
    assert.equal((await asApp(d.token, 'POST', 'events', 'app/8.2.0', { events: [event] })).json.results[0].status, 'applied');
    const wrote = (await device(d.deviceId)).lastWriteAt;
    assert.ok(wrote >= before - 60000);
    const again = await asApp(d.token, 'POST', 'events', 'app/8.2.0', { events: [event] });
    assert.equal(again.json.results[0].duplicate, true);
    assert.equal((await device(d.deviceId)).lastWriteAt, wrote);
    assert.equal((await api('DELETE', `admin/devices/${d.deviceId}`, { token: admin })).status, 204);
  });

  await t.test('1.3.0 主機健康：只有管理員；版本、資料量、同步、異常；不改資料', async () => {
    expectError(await api('GET', 'admin/health', { token: tokens.driver }), 403, 'forbidden');
    expectError(await api('GET', 'admin/health'), 401, 'unauthorized');
    expectError(await api('POST', 'admin/health', { token: admin, body: {} }), 405, 'method_not_allowed');
    const info = (await api('GET', 'info')).json;
    const get = async () => {
      const r = await api('GET', 'admin/health', { token: admin });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      return r.json;
    };
    const a = await get();
    assert.equal(a.server.serverVersion, info.serverVersion);
    assert.equal(a.server.variant, info.variant);
    assert.equal(a.server.schemaVersion, info.schemaVersion);
    assert.equal(a.server.expectedSchemaVersion, info.schemaVersion);
    assert.match(a.server.runtime, /^(Node\.js \d|PHP \d|Cloudflare Workers)/);
    assert.match(a.server.database, /^(SQLite 3\.|MySQL \d|MariaDB \d|Cloudflare D1)/);
    assert.ok(a.server.createdAt > 0 && a.server.createdAt <= a.time);
    assert.ok(a.data.databaseBytes > 0);
    assert.equal(a.data.records.length, 10);

    // 筆數與快照一致
    const snap = (await api('GET', 'snapshot', { token: admin })).json;
    const live = Object.fromEntries(a.data.records.map((r) => [r.entity, r.live]));
    assert.equal(live.vehicle, snap.snapshot.vehicles.length);
    assert.equal(live.trip, snap.snapshot.trips.length);
    assert.equal(live.driver, snap.snapshot.drivers.length);
    assert.equal(a.data.cursor, snap.cursor);

    const devices = (await api('GET', 'admin/devices', { token: admin })).json.devices.filter((d) => d.tokenExpiresAt !== null && d.tokenExpiresAt > a.time);
    assert.equal(a.devices.active, devices.length);
    assert.equal(a.devices.admins, devices.filter((d) => d.role === 'admin').length);
    assert.equal(a.devices.web + a.devices.current + a.devices.limited + a.devices.unsupported + a.devices.unknown, a.devices.active);

    // 事件的結果與異常：衝突、拒絕、舊版用戶端、找不到車輛的資料
    const old = await pair('viewer', '舊版 App');
    await asApp(old.token, 'GET', 'session', 'app/7.4');
    const id = uuid();
    const conflict = { ...ev('part', 'create', id, { entityUUID: id, name: '衝突', lastModifiedAt: nowApple() }), expectedRevision: 9 };
    const orphan = uuid();
    const r = await api('POST', 'events', { token: admin, body: { events: [conflict,
      ev('maintenance', 'create', orphan, { entityUUID: orphan, vehiclePlateNumber: 'NO-SUCH-1', maintenanceDate: nowApple(), lastModifiedAt: nowApple() })] } });
    assert.deepEqual(r.json.results.map((x) => x.status), ['conflict', 'applied']);
    const part = uuid();
    assert.equal((await asApp(old.token, 'POST', 'events', 'app/7.4', { events: [ev('part', 'create', part, { entityUUID: part, name: 'x', lastModifiedAt: nowApple() })] })).json.results[0].status, 'rejected');
    const b = await get();
    assert.equal(b.sync.last24h.conflict, a.sync.last24h.conflict + 1);
    assert.equal(b.sync.last24h.rejected, a.sync.last24h.rejected + 1);
    assert.equal(b.sync.last24h.applied, a.sync.last24h.applied + 1);
    assert.equal(b.data.cursor, a.data.cursor + 1);
    assert.ok(b.sync.lastWriteAt >= (a.sync.lastWriteAt ?? 0));
    const issue = (x, code) => x.issues.find((i) => i.code === code);
    assert.deepEqual(issue(b, 'conflicts'), { code: 'conflicts', severity: 'info', count: b.sync.last24h.conflict });
    assert.equal(issue(b, 'unsupported-clients').count, a.devices.unsupported + 1);
    assert.equal(issue(b, 'orphan-records').count, (issue(a, 'orphan-records')?.count ?? 0) + 1);
    assert.equal(issue(b, 'corrupt-records'), undefined);
    assert.equal(issue(b, 'schema-mismatch'), undefined);

    // 只讀取：再查一次，序號、稽核與歷史都沒有增加；回應不含權杖、姓名與車牌
    const c = await get();
    assert.deepEqual([c.data.cursor, c.data.audit, c.data.history], [b.data.cursor, b.data.audit, b.data.history]);
    const text = JSON.stringify(c);
    for (const secret of [admin, '王小明', 'ABC-1234', 'NO-SUCH-1', '舊版 App']) assert.ok(!text.includes(secret), secret);

    assert.equal((await api('POST', 'events', { token: admin, body: { events: [ev('maintenance', 'delete', orphan, null)] } })).json.results[0].status, 'applied');
    assert.equal((await api('DELETE', `admin/devices/${old.deviceId}`, { token: admin })).status, 204);
  });
}

// 授權的負向測試（1.3.0；docs/authorization.md）。由 api.test.mjs 在同一台主機呼叫。
// 依 routes.mjs 對每一個端點測試：沒有登入、無效或已撤銷的權杖、角色不足、不支援的方法、網頁登入沒有 CSRF 權杖；
// 再對每一種資料測試物件層級（別人的資料）與欄位層級（個資、簽核欄位）。

import { connect } from 'node:net';
import assert from 'node:assert/strict';

import { ROUTES } from './routes.mjs';

const ENTITIES = ['trip', 'vehicle', 'driver', 'maintenance', 'maintenanceItem', 'preset', 'tripRequest', 'part', 'workOrder', 'inspection'];
const CSRF = 'X-FleetDispatch-CSRF';

export async function authorizationSuite(t, h) {
  const { api, base, expectError, ev, uuid, nowApple, tokens } = h;
  const admin = tokens.admin;
  const asAdmin = (method, path, body) => api(method, path, { token: admin, body });
  const pair = async (role, deviceName, driverBinding = null) => {
    const code = (await asAdmin('POST', 'admin/pairing-codes', { role, ...(driverBinding ? { driverBinding } : {}) })).json;
    const deviceId = uuid();
    const r = await api('POST', 'pair', { body: { code: code.code, deviceId, deviceName, platform: 'ios' } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    return { deviceId, token: r.json.token };
  };
  const send = async (token, events) => (await api('POST', 'events', { token, body: { events } })).json.results.map((r) => r.reason ?? r.status);
  const raw = async (method, path, headers = {}, body) => {
    const res = await fetch(`${base}/api/v1/${path}`, { method, headers, body });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null, headers: res.headers };
  };
  /** 主機的狀態：被拒絕的請求不能改變它。 */
  const state = async () => {
    const [snap, devices, codes, info] = [await asAdmin('GET', 'snapshot'), await asAdmin('GET', 'admin/devices'), await asAdmin('GET', 'admin/pairing-codes'), await api('GET', 'info')];
    return JSON.stringify([snap.json.cursor, devices.json.devices.map((d) => [d.deviceId, d.role, d.driverBinding, d.revokedAt]).sort(), codes.json.codes.map((c) => c.id).sort(), info.json.name]);
  };

  const mine = { driverUuid: uuid(), driverName: '授權甲' };
  const other = { driverUuid: uuid(), driverName: '授權乙' };
  const driver = await pair('driver', '授權測試駕駛甲', mine);
  const driverB = await pair('driver', '授權測試駕駛乙', other);
  const viewer = await pair('viewer', '授權測試檢視者');
  const revoked = await pair('admin', '授權測試已撤銷');
  assert.equal((await asAdmin('DELETE', `admin/devices/${revoked.deviceId}`)).status, 204);

  const at = nowApple() - 60;
  const payloads = {
    trip: (id, who) => ({ entityUUID: id, driver: who.driverName, driverEntityUUID: who.driverUuid, vehiclePlateNumber: 'AUTH-1', mission: '授權', isCompleted: false }),
    vehicle: (id) => ({ entityUUID: id, plateNumber: 'AUTH-1' }),
    driver: (id, who) => ({ entityUUID: id, name: who.driverName, licenseNumber: 'LIC-授權', phoneNumber: '0900-授權', notes: '授權備註', licenseExpiryDate: 900000000, isArchived: true, archivedAt: 900000001, futureSecret: '以後新增的個資' }),
    maintenance: (id) => ({ entityUUID: id, vehiclePlateNumber: 'AUTH-1' }),
    maintenanceItem: (id) => ({ entityUUID: id, vehiclePlateNumber: 'AUTH-1', name: '機油' }),
    preset: (id) => ({ entityUUID: id, name: '預設' }),
    tripRequest: (id) => ({ entityUUID: id, status: 'pending', requestedBy: 'x', requestedByDeviceID: driverB.deviceId }),
    part: (id) => ({ entityUUID: id, name: '零件' }),
    workOrder: (id) => ({ entityUUID: id, vehiclePlateNumber: 'AUTH-1', title: '工單' }),
    inspection: (id, who) => ({ entityUUID: id, driverName: who.driverName, vehiclePlateNumber: 'AUTH-1', status: 'pass' }),
  };
  /** 每一種資料一筆，都屬於駕駛乙（或管理員）。 */
  const ids = Object.fromEntries(ENTITIES.map((e) => [e, e === 'driver' ? other.driverUuid : uuid()]));
  const build = (entity, who, time = at, id = ids[entity]) => ({ ...payloads[entity](id, who), lastModifiedAt: time });
  assert.deepEqual(await send(admin, ENTITIES.filter((e) => e !== 'tripRequest').map((e) => ev(e, 'create', ids[e], build(e, other)))), Array(9).fill('applied'));
  assert.deepEqual(await send(driverB.token, [ev('tripRequest', 'create', ids.tripRequest, build('tripRequest', other))]), ['applied']);

  /** 把路徑的 `*` 換成真的存在的對象：檢查失敗時真的會改到東西。 */
  const spare = (await asAdmin('POST', 'admin/pairing-codes', { role: 'viewer' })).json.id;
  const concrete = (pattern) => ({
    'admin/devices/*': `admin/devices/${driverB.deviceId}`,
    'admin/pairing-codes/*': `admin/pairing-codes/${spare}`,
    'admin/web-sessions/*': `admin/web-sessions/${driverB.deviceId}`,
    'admin/requests/*/approve': `admin/requests/${ids.tripRequest}/approve`,
    'admin/requests/*/reject': `admin/requests/${ids.tripRequest}/reject`,
  })[pattern] ?? pattern.replace('*/*', `trip/${ids.trip}`);
  const bodies = {
    'admin/devices/*': { role: 'admin' }, 'admin/pairing-codes': { role: 'admin' }, 'admin/server': { name: '被改名' },
    'admin/records/*/*': { set: { mission: '被改' }, expectedRevision: 1, reason: 'x' }, 'admin/records/*/*/delete': { expectedRevision: 1, reason: 'x' },
    'admin/requests/*/approve': { expectedRevision: 1 }, 'admin/requests/*/reject': { expectedRevision: 1, reason: 'x' },
    locations: { tripUUID: ids.trip, latitude: 25, longitude: 121, timestamp: nowApple() }, events: { events: [] },
  };
  const cases = ROUTES.flatMap(([pattern, methods]) => Object.entries(methods).map(([method, access]) => ({ pattern, method, access, path: concrete(pattern), body: method === 'GET' || method === 'DELETE' ? undefined : (bodies[pattern] ?? {}) })));

  await t.test('1.3.0 授權：每一個端點都拒絕沒有登入、無效與已撤銷的權杖，而且不改變任何資料', async () => {
    const before = await state();
    for (const c of cases.filter((x) => x.access !== 'public')) {
      const label = `${c.method} ${c.pattern}`;
      for (const token of [undefined, 'x'.repeat(43), revoked.token]) {
        const r = await api(c.method, c.path, { token, body: c.body });
        assert.deepEqual([r.status, r.json?.error?.code], [401, 'unauthorized'], `${label} ${token === undefined ? '沒有權杖' : token === revoked.token ? '已撤銷' : '無效'}`);
      }
      // 裝置 ID 不是身分證明：放在權杖的位置沒有用
      assert.equal((await api(c.method, c.path, { token: driver.deviceId, body: c.body })).status, 401, label);
      assert.equal((await raw(c.method, c.path, { Authorization: `Basic ${btoa('admin:admin')}` })).status, 401, label);
    }
    assert.equal(await state(), before);
  });

  await t.test('1.3.0 授權：駕駛與檢視者不能使用管理端點；檢視者不能回報位置；沒有列出的方法與路徑一律拒絕', async () => {
    const before = await state();
    for (const c of cases) {
      const label = `${c.method} ${c.pattern}`;
      for (const [role, token] of [['driver', driver.token], ['viewer', viewer.token]]) {
        const denied = c.access === 'admin' || (c.access === 'writer' && role === 'viewer');
        if (denied) expectError(await api(c.method, c.path, { token, body: c.body }), 403, 'forbidden');
        // unpair 會讓後面的測試失去權杖；公開端點與可以使用的端點由其他測試涵蓋
      }
      for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
        if (ROUTES.find(([p]) => p === c.pattern)[1][method]) continue;
        assert.equal((await raw(method, c.path, { Authorization: `Bearer ${driver.token}` })).status, 405, `${method} ${label}`);
      }
    }
    for (const path of ['admin', 'admin/', 'admin/nope', 'admin/devices/x/y', 'Admin/devices', 'admin/records/trip', 'constructor', '__proto__', 'admin//devices', 'admin/%64evices/x/y']) {
      const r = await raw('GET', path, { Authorization: `Bearer ${viewer.token}` });
      assert.ok(r.status === 404 || r.status === 403, `${path} ${r.status}`);
    }
    assert.equal(await state(), before);
  });

  await t.test('1.3.0 授權：網頁登入的 Cookie 對每一個寫入端點都要 CSRF 權杖，也不能當成 Bearer 權杖使用', async () => {
    const code = (await asAdmin('POST', 'admin/pairing-codes', { role: 'admin' })).json.code;
    const login = await raw('POST', 'web/login', { 'Content-Type': 'application/json', [CSRF]: '1' }, JSON.stringify({ code, deviceName: '授權測試瀏覽器' }));
    assert.equal(login.status, 200);
    const cookie = login.headers.getSetCookie().find((x) => /fd_admin=/.test(x)).split(';')[0];
    const csrf = login.json.web.csrfToken;
    const json = { 'Content-Type': 'application/json' };
    const before = await state();
    for (const c of cases.filter((x) => x.access !== 'public')) {
      const label = `${c.method} ${c.pattern}`;
      const body = c.body === undefined ? undefined : JSON.stringify(c.body);
      const type = body === undefined ? {} : json;
      assert.equal((await raw(c.method, c.path, { ...type, Authorization: `Bearer ${cookie.split('=')[1]}` }, body)).status, 401, `${label} Cookie 當成 Bearer`);
      if (c.method === 'GET') continue;
      for (const extra of [{}, { [CSRF]: 'x' }, { [CSRF]: csrf, 'Sec-Fetch-Site': 'cross-site' }]) {
        const r = await raw(c.method, c.path, { ...type, Cookie: cookie, ...extra }, body);
        assert.deepEqual([r.status, r.json?.error?.code], [403, 'csrf_failed'], label);
      }
    }
    assert.equal(await state(), before);

    // 角色改變立即生效：降級後同一個 Cookie 不能再使用管理端點，也不能把自己改回來
    const id = login.json.deviceId;
    assert.equal((await asAdmin('PATCH', `admin/devices/${id}`, { role: 'viewer' })).status, 200);
    expectError(await raw('GET', 'admin/devices', { Cookie: cookie }), 403, 'forbidden');
    expectError(await raw('PATCH', `admin/devices/${id}`, { ...json, Cookie: cookie, [CSRF]: csrf }, JSON.stringify({ role: 'admin' })), 403, 'forbidden');
    assert.equal((await asAdmin('DELETE', `admin/devices/${id}`)).status, 204);
    expectError(await raw('GET', 'session', { Cookie: cookie }), 401, 'unauthorized');
  });

  await t.test('1.3.0 授權：物件層級。駕駛不能建立、修改、覆寫、刪除別人的或管理用的資料；檢視者不能寫入', async () => {
    const before = await state();
    const now = nowApple();
    const deny = { trip: 'not-own-trip', inspection: 'not-own-inspection' };
    for (const e of ENTITIES) {
      const rejected = (await api('POST', 'events', { token: driver.token, body: { events: [
        ev(e, 'update', ids[e], build(e, other, now)), // 修改別人的
        ev(e, 'update', ids[e], build(e, mine, now)), // 改成自己的（接收）
        ev(e, 'create', ids[e], build(e, mine, now)), // 以建立覆寫
        ev(e, 'delete', ids[e], null),
      ] } })).json.results;
      assert.ok(rejected.every((r) => r.status === 'rejected'), `${e}: ${JSON.stringify(rejected)}`);
      const expected = { tripRequest: ['not-own-request', 'not-own-request', 'request-already-exists', 'only-admin-can-delete'] }[e] ?? [deny[e] ?? 'role', deny[e] ?? 'role', deny[e] ?? 'role', 'role'];
      assert.deepEqual(rejected.map((r) => r.reason), expected, e);
      // 拒絕的回應不透露內容
      assert.ok(rejected.every((r) => !('current' in r) && !('event' in r)), e);
      const id = uuid();
      assert.deepEqual(await send(viewer.token, [ev(e, 'create', id, build(e, mine, now, id)), ev(e, 'update', ids[e], build(e, other, now)), ev(e, 'delete', ids[e], null)]), ['role', 'role', 'role'], e);
    }
    // 替別人建立
    const [t2, i2, r2] = [uuid(), uuid(), uuid()];
    assert.deepEqual(await send(driver.token, [ev('trip', 'create', t2, build('trip', other, now, t2)), ev('inspection', 'create', i2, build('inspection', other, now, i2)), ev('tripRequest', 'create', r2, build('tripRequest', mine, now, r2))]),
      ['not-own-trip', 'not-own-inspection', 'requester-mismatch']);
    // 別人的車趟不能回報位置，也看不到位置
    expectError(await api('POST', 'locations', { token: driver.token, body: bodies.locations }), 403, 'forbidden');
    assert.equal(await state(), before);
    assert.equal((await api('POST', 'locations', { token: driverB.token, body: bodies.locations })).status, 204);
    const seen = async (token) => (await api('GET', 'locations', { token })).json.locations.filter((l) => l.tripUUID === ids.trip).length;
    assert.deepEqual([await seen(driver.token), await seen(driverB.token), await seen(viewer.token), await seen(admin)], [0, 1, 1, 1]);
  });

  await t.test('1.3.0 授權：權限以處理當時為準（本體還在傳送時被撤銷就不處理）；撤銷自己登出的管理員時刪除他留下的配對碼', async () => {
    const url = new URL(base);
    /** 先送出標頭與一部分本體，執行 during 之後才送完；回傳狀態碼。 */
    const slow = (method, path, token, body, during) => new Promise((resolve, reject) => {
      const text = JSON.stringify(body);
      const socket = connect(Number(url.port), url.hostname, () => {
        socket.write(`${method} /api/v1/${path} HTTP/1.1\r\nHost: ${url.host}\r\nAuthorization: Bearer ${token}\r\nContent-Type: application/json\r\nContent-Length: ${text.length}\r\nConnection: close\r\n\r\n${text.slice(0, 5)}`);
        setTimeout(() => during().then(() => socket.write(text.slice(5)), reject), 300);
      });
      let out = '';
      socket.on('data', (d) => { out += d; const m = /^HTTP\/1\.1 (\d+)/.exec(out); if (m) { resolve(Number(m[1])); socket.destroy(); } });
      socket.on('error', reject);
    });
    const target = await pair('viewer', '授權測試提升的對象');
    for (const [method, path, body] of [['POST', 'admin/pairing-codes', { role: 'admin' }], ['PATCH', `admin/devices/${target.deviceId}`, { role: 'admin' }], ['POST', 'events', { events: [] }]]) {
      const d = await pair('admin', '授權測試傳送中撤銷');
      assert.equal(await slow(method, path, d.token, body, async () => { assert.equal((await asAdmin('DELETE', `admin/devices/${d.deviceId}`)).status, 204); }), 401, path);
    }
    assert.equal((await asAdmin('GET', 'admin/devices')).json.devices.find((d) => d.deviceId === target.deviceId).role, 'viewer');
    assert.equal((await asAdmin('DELETE', `admin/devices/${target.deviceId}`)).status, 204);

    const left = await pair('admin', '授權測試自己登出');
    const code = (await api('POST', 'admin/pairing-codes', { token: left.token, body: { role: 'admin' } })).json;
    assert.equal((await api('POST', 'unpair', { token: left.token })).status, 204);
    const listed = async () => (await asAdmin('GET', 'admin/pairing-codes')).json.codes.some((c) => c.id === code.id);
    assert.equal(await listed(), true, '自己登出時保留（docs/authorization.md §5）');
    assert.equal((await asAdmin('DELETE', `admin/devices/${left.deviceId}`)).status, 204);
    assert.equal(await listed(), false);
  });

  await t.test('1.3.0 授權：讀取範圍與欄位。快照與增量相同；主機不認得的駕駛人欄位也不外流；刪除的紀錄不透露給範圍外的人', async () => {
    const id = uuid(); // 乙的另一趟，刪除後留下墓碑
    assert.deepEqual(await send(admin, [ev('trip', 'create', id, build('trip', other, at, id)), ev('trip', 'delete', id, null)]), ['applied', 'applied']);
    const visible = async (token) => {
      const snap = (await api('GET', 'snapshot', { token })).json;
      const out = { snapshot: JSON.stringify(snap), changes: '', seen: {} };
      for (let since = 0; ;) {
        const r = (await api('GET', `changes?since=${since}&limit=1000`, { token })).json;
        out.changes += JSON.stringify(r.changes);
        since = r.cursor;
        if (!r.hasMore) break;
      }
      for (const e of [...ENTITIES, 'tombstone']) {
        const target = e === 'tombstone' ? id : ids[e];
        out.seen[e] = [e !== 'tombstone' && out.snapshot.includes(`"entityUUID":"${target}"`), out.changes.includes(`"id":"${target}"`)];
      }
      return out;
    };
    const both = [true, true];
    const none = [false, false];
    const common = { vehicle: both, driver: both, maintenance: both, maintenanceItem: both, preset: both, part: both, workOrder: both };
    const a = await visible(driver.token);
    assert.deepEqual(a.seen, { trip: none, ...common, tripRequest: none, inspection: none, tombstone: none });
    const b = await visible(driverB.token);
    assert.deepEqual(b.seen, { trip: both, ...common, tripRequest: both, inspection: both, tombstone: [false, true] });
    const v = await visible(viewer.token);
    assert.deepEqual(v.seen, { trip: both, ...common, tripRequest: both, inspection: both, tombstone: [false, true] });
    for (const secret of ['LIC-授權', '0900-授權', '授權備註', 'futureSecret', '以後新增的個資']) {
      for (const [who, x] of [['其他駕駛', a], ['檢視者', v]]) assert.ok(!x.snapshot.includes(secret) && !x.changes.includes(secret), `${who} ${secret}`);
      assert.ok(b.snapshot.includes(secret) && b.changes.includes(secret), `本人看得到 ${secret}`);
    }
    const redacted = JSON.parse(v.snapshot).snapshot.drivers.find((d) => d.entityUUID === ids.driver);
    assert.deepEqual(redacted, { entityUUID: ids.driver, name: other.driverName, lastModifiedAt: at, isArchived: true, archivedAt: 900000001, licenseNumber: '', phoneNumber: '', notes: '' });
    // 綁定改變立即生效
    assert.equal((await asAdmin('PATCH', `admin/devices/${driverB.deviceId}`, { driverBinding: mine })).status, 200);
    assert.deepEqual((await visible(driverB.token)).seen.trip, none);
    assert.ok(!(await visible(driverB.token)).snapshot.includes('0900-授權'));
    assert.equal((await asAdmin('PATCH', `admin/devices/${driverB.deviceId}`, { driverBinding: other })).status, 200);
  });

  await t.test('1.3.0 授權：撤銷或降級管理員時，它建立、還沒有使用的配對碼一併失效；自行登出不影響', async () => {
    const codes = async () => (await asAdmin('GET', 'admin/pairing-codes')).json.codes.map((c) => c.id);
    const make = async (token) => (await api('POST', 'admin/pairing-codes', { token, body: { role: 'admin' } })).json;
    const lastAudit = async (id) => JSON.parse((await asAdmin('GET', `admin/audit?entity=device&id=${id}&limit=1`)).json.entries[0].summary);

    const a = await pair('admin', '會被撤銷的管理員');
    const [c1, c2] = [await make(a.token), await make(a.token)];
    assert.equal((await asAdmin('DELETE', `admin/devices/${a.deviceId}`)).status, 204);
    let left = await codes();
    assert.ok(!left.includes(c1.id) && !left.includes(c2.id) && left.includes(spare));
    assert.equal((await lastAudit(a.deviceId)).codes, 2);

    const b = await pair('admin', '會被降級的管理員');
    const c3 = await make(b.token);
    assert.equal((await asAdmin('PATCH', `admin/devices/${b.deviceId}`, { role: 'admin' })).status, 200);
    assert.ok((await codes()).includes(c3.id), '仍是管理員時保留');
    assert.equal((await asAdmin('PATCH', `admin/devices/${b.deviceId}`, { role: 'driver' })).status, 200);
    assert.ok(!(await codes()).includes(c3.id));
    assert.equal((await lastAudit(b.deviceId)).codes, 1);
    assert.equal((await asAdmin('DELETE', `admin/devices/${b.deviceId}`)).status, 204);

    const c = await pair('admin', '自行登出的管理員');
    const c4 = await make(c.token);
    assert.equal((await api('POST', 'unpair', { token: c.token })).status, 204);
    assert.ok((await codes()).includes(c4.id), '自行登出不影響配對碼');
    left = await codes();
    assert.ok(left.includes(spare));
    assert.equal((await asAdmin('DELETE', `admin/pairing-codes/${c4.id}`)).status, 204);
  });

  await t.test('1.3.0 授權：被拒絕的請求留下稽核紀錄（端點的樣式與原因，不含內容），每台裝置每小時最多 20 筆', async () => {
    const d = await pair('driver', '被拒絕的駕駛', mine);
    const query = async () => (await asAdmin('GET', `admin/audit?operation=denied&deviceId=${d.deviceId}&limit=100`)).json.entries;
    expectError(await api('PATCH', `admin/devices/${driverB.deviceId}`, { token: d.token, body: { role: 'admin', driverBinding: null } }), 403, 'forbidden');
    expectError(await api('POST', 'locations', { token: d.token, body: bodies.locations }), 403, 'forbidden');
    expectError(await api('POST', 'locations', { token: d.token, body: { ...bodies.locations, tripUUID: uuid() } }), 403, 'forbidden');
    const rows = await query();
    assert.deepEqual(rows.map((r) => [r.entity, r.entityId, r.outcome, JSON.parse(r.summary)]), [
      ['device', d.deviceId, 'failed', { route: 'POST locations', reason: 'scope' }],
      ['device', d.deviceId, 'failed', { route: 'PATCH admin/devices/*', reason: 'role' }],
    ], '不存在的車趟不算越權');
    const health = (await asAdmin('GET', 'admin/health')).json;
    assert.ok(health.sync.denied24h >= 2);
    assert.equal(health.issues.find((i) => i.code === 'denied-requests').count, health.sync.denied24h);
    for (let i = 0; i < 25; i++) assert.equal((await api('GET', 'admin/devices', { token: d.token })).status, 403);
    assert.equal((await query()).length, 20);
    // 一般使用者不能讀取、匯出、修改或刪除稽核紀錄；管理員也沒有修改或刪除的端點
    for (const token of [d.token, admin]) {
      for (const method of ['DELETE', 'PATCH', 'PUT', 'POST']) assert.equal((await api(method, 'admin/audit', { token, body: {} })).status, 405);
      assert.equal((await api('DELETE', `admin/audit/${rows[0].id}`, { token })).status, 404);
    }
    for (const x of [d, driver, driverB, viewer]) assert.equal((await asAdmin('DELETE', `admin/devices/${x.deviceId}`)).status, 204);
    assert.equal((await asAdmin('DELETE', `admin/pairing-codes/${spare}`)).status, 204);
    const plate = ids.vehicle;
    assert.deepEqual(await send(admin, [ev('trip', 'update', ids.trip, { ...build('trip', other, nowApple()), isCompleted: true })]), ['applied']);
    assert.deepEqual(await send(admin, [ev('vehicle', 'delete', plate, null), ...['driver', 'preset', 'tripRequest', 'part'].map((e) => ev(e, 'delete', ids[e], null))]), Array(5).fill('applied'));
  });
}

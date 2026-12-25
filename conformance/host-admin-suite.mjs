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

  // ───────── 網頁工作階段 ─────────

  const CSRF = 'X-FleetDispatch-CSRF';
  /** 以網頁管理的方式登入，回傳帶 Cookie 與 CSRF 權杖呼叫 API 的函式。 */
  const webLogin = async (deviceName, remember = false) => {
    const code = await api('POST', 'admin/pairing-codes', { token: admin, body: { role: 'admin' } });
    const res = await fetch(`${base}/api/v1/web/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', [CSRF]: '1' }, body: JSON.stringify({ code: code.json.code, deviceName, remember }) });
    assert.equal(res.status, 200);
    const me = await res.json();
    const cookie = res.headers.getSetCookie().find((c) => /fd_admin=/.test(c)).split(';')[0];
    const call = async (method, path, body) => {
      const r = await fetch(`${base}/api/v1/${path}`, { method, headers: { Cookie: cookie, [CSRF]: me.web.csrfToken, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
      const text = await r.text();
      return { status: r.status, json: text ? JSON.parse(text) : null, headers: r.headers };
    };
    return { deviceId: me.deviceId, call, cookie };
  };

  await t.test('1.3.0 網頁工作階段：檢視、撤銷一個或其他全部；撤銷後立即失效；不影響 App 的配對', async () => {
    const app = await pair('admin', '另一台管理員 App', 'macos');
    const [a, b, c] = [await webLogin('瀏覽器甲', true), await webLogin('瀏覽器乙'), await webLogin('瀏覽器丙')];
    expectError(await api('GET', 'admin/web-sessions', { token: tokens.driver }), 403, 'forbidden');
    expectError(await api('POST', 'admin/web-sessions/revoke-others', { token: tokens.driver }), 403, 'forbidden');

    let r = await a.call('GET', 'admin/web-sessions');
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const byId = Object.fromEntries(r.json.sessions.map((s) => [s.deviceId, s]));
    assert.deepEqual([byId[a.deviceId].current, byId[a.deviceId].kind, byId[a.deviceId].name], [true, 'remember', '瀏覽器甲']);
    assert.deepEqual([byId[b.deviceId].current, byId[b.deviceId].kind], [false, 'session']);
    assert.ok(byId[b.deviceId].sessionUntil > Date.now() && byId[b.deviceId].expiresAt <= byId[b.deviceId].sessionUntil);
    assert.equal(byId[app.deviceId], undefined, 'App 的配對不在清單');
    assert.equal(r.json.sessions.filter((s) => s.current).length, 1);
    assert.equal((await api('GET', 'admin/web-sessions', { token: admin })).json.sessions.filter((s) => s.current).length, 0, '以 App 查詢時沒有「目前的登入」');

    // 個別撤銷：乙立即失效，其他不受影響；不能撤銷自己、App 的配對、不存在的
    assert.equal((await a.call('DELETE', `admin/web-sessions/${b.deviceId}`)).status, 204);
    expectError(await b.call('GET', 'session'), 401, 'unauthorized');
    assert.equal((await c.call('GET', 'session')).status, 200);
    expectError(await a.call('DELETE', `admin/web-sessions/${b.deviceId}`), 404, 'not_found');
    expectError(await a.call('DELETE', `admin/web-sessions/${a.deviceId}`), 409, 'current_session');
    expectError(await a.call('DELETE', `admin/web-sessions/${app.deviceId}`), 404, 'not_found');
    expectError(await a.call('DELETE', `admin/web-sessions/${uuid()}`), 404, 'not_found');
    expectError(await a.call('DELETE', 'admin/web-sessions/nope'), 400, 'invalid_request');
    assert.equal((await asApp(app.token, 'GET', 'session')).status, 200);
    // 撤銷要帶 CSRF 權杖
    const noCsrf = await fetch(`${base}/api/v1/admin/web-sessions/revoke-others`, { method: 'POST', headers: { Cookie: a.cookie } });
    assert.equal(noCsrf.status, 403);
    assert.equal((await c.call('GET', 'session')).status, 200);

    // 撤銷其他全部：只留下自己；App 都還在
    const pairedApps = async () => (await api('GET', 'admin/devices', { token: admin })).json.devices.filter((d) => d.platform !== 'web' && d.revokedAt === null).map((d) => d.deviceId).sort();
    const before = await pairedApps();
    r = await a.call('POST', 'admin/web-sessions/revoke-others');
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.ok(r.json.revoked >= 1);
    expectError(await c.call('GET', 'session'), 401, 'unauthorized');
    assert.deepEqual((await a.call('GET', 'admin/web-sessions')).json.sessions.map((s) => s.deviceId), [a.deviceId]);
    assert.deepEqual(await pairedApps(), before, 'App 的配對沒有被撤銷');
    assert.equal((await a.call('POST', 'admin/web-sessions/revoke-others')).json.revoked, 0, '沒有其他登入時是 0');
    // 以 App 管理員執行：撤銷全部網頁登入
    assert.equal((await asApp(app.token, 'POST', 'admin/web-sessions/revoke-others')).json.revoked, 1);
    expectError(await a.call('GET', 'session'), 401, 'unauthorized');

    const audit = (await api('GET', 'admin/audit?entity=device&limit=50', { token: admin })).json.entries;
    const one = audit.find((e) => e.operation === 'web-revoke');
    assert.deepEqual([one.entityId, one.deviceId, one.outcome, JSON.parse(one.summary)], [b.deviceId, a.deviceId, 'ok', { name: '瀏覽器乙', role: 'admin' }]);
    assert.equal(audit.filter((e) => e.operation === 'web-revoke-all').length, 2, '沒有撤銷任何登入時不留紀錄');
    assert.equal((await api('DELETE', `admin/devices/${app.deviceId}`, { token: admin })).status, 204);
  });

  // ───────── 操作稽核 ─────────

  await t.test('1.3.0 操作稽核：依操作者、時間、動作、結果篩選與分頁；記錄失敗；匯出 CSV 並遮蔽內容', async () => {
    const get = async (q) => {
      const r = await api('GET', 'admin/audit?' + q, { token: admin });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      return r.json;
    };
    // 失敗的登入與配對、被「最後一位管理員」擋下的操作
    const start = Date.now() - 5000;
    const web = await fetch(`${base}/api/v1/web/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', [CSRF]: '1' }, body: JSON.stringify({ code: 'WRNG-CODE', deviceName: '=HYPERLINK("x")' }) });
    assert.equal(web.status, 401);
    expectError(await api('POST', 'pair', { body: { code: 'WRNG-PAIR', deviceId: uuid(), deviceName: '猜測的裝置' } }), 401, 'invalid_code');
    const me = (await api('GET', 'session', { token: admin })).json.deviceId;
    expectError(await api('PATCH', `admin/devices/${me}`, { token: admin, body: { role: 'viewer' } }), 409, 'last_admin');
    const failed = await get(`outcome=failed&from=${start}&limit=500`);
    assert.deepEqual(failed.entries.map((e) => [e.entity, e.operation, e.deviceName === '' ? '' : e.deviceName, JSON.parse(e.summary).reason]).slice(0, 3), [
      ['device', 'update', failed.entries[0].deviceName, 'last_admin'], ['device', 'pair', '猜測的裝置', 'invalid_code'], ['device', 'web-login', '=HYPERLINK("x")', 'invalid_code']]);
    assert.ok(failed.entries.every((e) => e.outcome === 'failed'));
    assert.ok(!JSON.stringify(failed).includes('WRNG'), '不記輸入的配對碼');

    // 篩選可以組合；分頁不重複、不遺漏
    const all = await get('limit=500');
    const same = (a, b) => assert.deepEqual(a.map((e) => e.id), b.map((e) => e.id));
    same((await get('entity=pairingCode&operation=create&limit=500')).entries, all.entries.filter((e) => e.entity === 'pairingCode' && e.operation === 'create'));
    same((await get(`deviceId=${me.toLowerCase()}&limit=500`)).entries, all.entries.filter((e) => e.deviceId === me));
    const kinds = new Set(['trip', 'vehicle', 'driver', 'maintenance', 'maintenanceItem', 'preset', 'tripRequest', 'part', 'workOrder', 'inspection']);
    same((await get('entity=data&operation=create&limit=500')).entries, all.entries.filter((e) => kinds.has(e.entity) && e.operation === 'create'));
    const mid = all.entries[Math.floor(all.entries.length / 2)];
    same((await get(`from=${mid.at}&limit=500`)).entries, all.entries.filter((e) => e.at >= mid.at));
    same((await get(`to=${mid.at}&limit=500`)).entries, all.entries.filter((e) => e.at < mid.at));
    const withId = all.entries.find((e) => e.entity === 'vehicle');
    same((await get(`entity=vehicle&id=${withId.entityId}&limit=500`)).entries, all.entries.filter((e) => e.entity === 'vehicle' && e.entityId === withId.entityId));
    const codes = all.entries.filter((e) => e.entity === 'pairingCode');
    const paged = [];
    for (let next = null, i = 0; i < 100; i++) {
      const page = await get(`entity=pairingCode&limit=2${next === null ? '' : `&before=${next}`}`);
      paged.push(...page.entries);
      next = page.next;
      if (next === null) break;
    }
    same(paged, codes);
    assert.deepEqual((await get('operation=nothing-here')).entries, []);
    for (const bad of ['outcome=nope', 'deviceId=x', 'id=x', 'entity=a%27b', 'operation=' + 'x'.repeat(17), 'from=abc', 'from=20&to=10']) {
      expectError(await api('GET', 'admin/audit?' + bad, { token: admin }), 400, 'invalid_request');
      expectError(await api('GET', 'admin/audit/export?' + bad, { token: admin }), 400, 'invalid_request');
    }

    // 匯出：只有管理員；內容與查詢相同、防公式注入、不含行程內容；匯出本身也留下紀錄
    expectError(await api('GET', 'admin/audit/export', { token: tokens.driver }), 403, 'forbidden');
    expectError(await api('GET', 'admin/audit/export?tz=Nope', { token: admin }), 400, 'invalid_request');
    const res = await fetch(`${base}/api/v1/admin/audit/export?tz=Asia%2FTaipei`, { headers: { Authorization: `Bearer ${admin}` } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'text/csv; charset=utf-8');
    assert.match(res.headers.get('content-disposition'), /^attachment; filename="FleetDispatch_audit_\d{4}-\d{2}-\d{2}\.csv"/);
    const bytes = new Uint8Array(await res.arrayBuffer());
    assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
    const csv = new TextDecoder().decode(bytes);
    const total = (await get('limit=500')).entries;
    assert.deepEqual([total[0].entity, total[0].operation, JSON.parse(total[0].summary).count], ['audit', 'export', csv.trimEnd().split('\r\n').length - 1]);
    const lines = csv.trimEnd().split('\r\n');
    assert.equal(lines[0], '編號,日期,時間,操作者,操作者裝置 ID,動作,資料種類,資料 ID,結果,摘要');
    const line = (id) => lines.find((l) => l.startsWith(`${id},`));
    const login = failed.entries[2];
    const local = new Date(login.at + 8 * 3600000).toISOString();
    assert.equal(line(login.id), `${login.id},${local.slice(0, 10)},${local.slice(11, 16)},"'=HYPERLINK(""x"")",,web-login,device,,失敗,reason=invalid_code`);
    const vehicle = total.find((e) => e.entity === 'vehicle' && e.operation === 'create');
    assert.ok(line(vehicle.id).endsWith(`,成功,plateNumber=${JSON.parse(vehicle.summary).plateNumber}`), line(vehicle.id));
    for (const secret of [admin, tokens.driver, '總公司', '送貨', '新竹', '0912-000', '0912-345', 'A123456789', 'codeId']) assert.ok(!csv.includes(secret), secret);
    // 篩選後匯出
    const part = await (await fetch(`${base}/api/v1/admin/audit/export?outcome=failed&from=${start}`, { headers: { Authorization: `Bearer ${admin}` } })).text();
    assert.equal(part.trimEnd().split('\r\n').length - 1, (await get(`outcome=failed&from=${start}&limit=500`)).entries.length);
  });
}

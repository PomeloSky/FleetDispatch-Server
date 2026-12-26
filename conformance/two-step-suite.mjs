// 管理員兩步驟驗證（1.3.0；docs/protocol.md §7.12）的相容性測試。由 api.test.mjs 在同一台主機呼叫，結束時停用。
// 驗證碼由這裡依 RFC 6238 自行計算（不使用主機的套件），確認三種實作都符合標準的驗證器 App。

import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

const CSRF = 'X-FleetDispatch-CSRF';
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function totpAt(secret, ms) {
  let bits = '';
  for (const c of secret) bits += BASE32.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(ms / 30000)));
  const mac = createHmac('sha1', key).update(counter).digest();
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}

/** 同一組驗證碼只能用一次：依序給出還沒用過、主機仍接受的驗證碼；三個都用完時等下一個 30 秒。 */
export function codeSource(secret) {
  let used = 0;
  return async () => {
    for (;;) {
      const step = Math.max(used + 1, Math.floor(Date.now() / 30000) - 1);
      if (step <= Math.floor(Date.now() / 30000) + 1) {
        used = step;
        return totpAt(secret, step * 30000);
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  };
}

export async function twoStepSuite(t, h) {
  const { api, base, expectError, uuid, tokens } = h;
  const admin = tokens.admin;
  const asAdmin = (method, path, body) => api(method, path, { token: admin, body });
  const ok = (r) => {
    assert.equal(r.status, 200, JSON.stringify(r.json));
    return r.json;
  };
  const newCode = async (role) => ok(await asAdmin('POST', 'admin/pairing-codes', { role })).code;
  const login = async (body) => {
    const res = await fetch(`${base}/api/v1/web/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', [CSRF]: '1' }, body: JSON.stringify({ deviceName: '兩步驟瀏覽器', ...body }) });
    return { status: res.status, json: await res.json(), cookie: res.headers.getSetCookie().find((c) => /fd_admin=/.test(c))?.split(';')[0], headers: res.headers };
  };
  const pair = (code, extra = {}) => api('POST', 'pair', { body: { code, deviceId: uuid(), deviceName: '兩步驟裝置', platform: 'ios', ...extra } });
  const audit = async (query) => ok(await asAdmin('GET', `admin/audit?${query}`)).entries;
  /** 錯的驗證碼：避開目前有效的三組。 */
  const wrong = (secret) => {
    const valid = [-1, 0, 1, 2].map((d) => totpAt(secret, Date.now() + d * 30000));
    return ['000000', '111111', '222222', '333333', '444444'].find((c) => !valid.includes(c));
  };
  let secret;
  let next;
  let recovery;

  await t.test('1.3.0 兩步驟驗證：預設關閉、不影響任何操作；登記後要輸入第一組驗證碼才生效', async () => {
    assert.ok(ok(await api('GET', 'info')).features.includes('totp'));
    assert.deepEqual(ok(await asAdmin('GET', 'admin/totp')), { enabled: false, suspended: false, authenticators: [], recoveryCodesLeft: 0, verifiedUntil: null });
    assert.deepEqual(ok(await asAdmin('POST', 'admin/totp/verify', { totp: '123456' })), { verifiedUntil: null });
    for (const path of ['admin/totp/recovery-codes', 'admin/totp/disable']) expectError(await asAdmin('POST', path, {}), 409, 'totp_not_enabled');
    for (const label of [undefined, '', '  ', 5, 'x'.repeat(51)]) expectError(await asAdmin('POST', 'admin/totp/authenticators', { label }), 400, 'invalid_request');

    const first = ok(await asAdmin('POST', 'admin/totp/authenticators', { label: '沒有完成的' }));
    const e = ok(await asAdmin('POST', 'admin/totp/authenticators', { label: '管理員: 甲的手機' }));
    assert.match(e.secret, /^[A-Z2-7]{32}$/);
    assert.notEqual(e.secret, first.secret);
    assert.ok(e.expiresAt > Date.now() + 14 * 60000 && e.expiresAt < Date.now() + 16 * 60000);
    const uri = new URL(e.uri);
    assert.equal(uri.protocol + '//' + uri.host, 'otpauth://totp');
    assert.equal(uri.searchParams.get('secret'), e.secret);
    assert.equal(uri.searchParams.get('issuer'), ok(await api('GET', 'info')).name);
    assert.equal(uri.searchParams.get('algorithm') ?? 'SHA1', 'SHA1');
    assert.equal(uri.searchParams.get('digits') ?? '6', '6');
    assert.equal(uri.searchParams.get('period') ?? '30', '30');
    assert.ok(decodeURIComponent(uri.pathname).endsWith(':管理員  甲的手機'), decodeURIComponent(uri.pathname));

    // 還沒確認之前不生效；重新登記後之前沒完成的作廢；別的管理員不能替你確認
    assert.equal(ok(await asAdmin('GET', 'admin/totp')).enabled, false);
    expectError(await asAdmin('POST', `admin/totp/authenticators/${first.id}/confirm`, { totp: totpAt(first.secret, Date.now()) }), 404, 'not_found');
    const other = ok(await pair(await newCode('admin'), { deviceName: '另一位管理員' }));
    expectError(await api('POST', `admin/totp/authenticators/${e.id}/confirm`, { token: other.token, body: { totp: totpAt(e.secret, Date.now()) } }), 404, 'not_found');
    expectError(await asAdmin('POST', `admin/totp/authenticators/${e.id}/confirm`, { totp: wrong(e.secret) }), 403, 'totp_invalid');
    expectError(await asAdmin('POST', `admin/totp/authenticators/${e.id}/confirm`, { totp: totpAt(e.secret, Date.now() - 300000) }), 403, 'totp_invalid');
    expectError(await asAdmin('POST', `admin/totp/authenticators/${e.id}/confirm`, {}), 403, 'totp_invalid');
    expectError(await asAdmin('POST', 'admin/totp/authenticators/nope/confirm', { totp: '000000' }), 404, 'not_found');

    const waiting = ok(await api('POST', 'admin/totp/authenticators', { token: other.token, body: { label: '同時登記的' } }));
    secret = e.secret;
    next = codeSource(secret);
    const code = await next();
    const done = ok(await asAdmin('POST', `admin/totp/authenticators/${e.id}/confirm`, { totp: `${code.slice(0, 3)} ${code.slice(3)}` }));
    assert.equal(done.enabled, true);
    assert.deepEqual(done.authenticators.map((a) => [a.id, a.label]), [[e.id, '管理員: 甲的手機']]);
    assert.equal(done.recoveryCodes.length, 10);
    assert.equal(new Set(done.recoveryCodes).size, 10);
    for (const c of done.recoveryCodes) assert.match(c, /^[2-9A-HJKMNP-Z]{5}-[2-9A-HJKMNP-Z]{5}$/);
    assert.equal(done.recoveryCodesLeft, 10);
    assert.ok(done.verifiedUntil > Date.now());
    // 啟用之後，之前沒有完成的登記作廢：重新登記需要第二步
    expectError(await api('POST', `admin/totp/authenticators/${waiting.id}/confirm`, { token: other.token, body: { totp: totpAt(waiting.secret, Date.now()) } }), 404, 'not_found');
    expectError(await api('POST', 'admin/totp/authenticators', { token: other.token, body: { label: '再登記' } }), 403, 'totp_required');
    assert.equal(ok(await asAdmin('GET', 'admin/totp')).authenticators.length, 1);
    recovery = done.recoveryCodes;
    expectError(await asAdmin('POST', `admin/totp/authenticators/${e.id}/confirm`, { totp: code }), 404, 'not_found');
    // 密鑰與恢復碼不能再取得
    const status = JSON.stringify(ok(await asAdmin('GET', 'admin/totp')));
    assert.ok(!status.includes(secret) && !recovery.some((c) => status.includes(c)));
    // 已經配對的 App 照常使用（舊版 App 也是）
    assert.equal((await api('GET', 'snapshot', { token: other.token })).status, 200);
    assert.equal((await asAdmin('DELETE', `admin/devices/${other.deviceId}`)).status, 204);
  });

  await t.test('1.3.0 兩步驟驗證：網頁登入與配對管理員都要第二步；缺少或錯誤時配對碼不會用掉；同一組驗證碼只能用一次', async () => {
    const code = await newCode('admin');
    expectError(await login({ code }), 403, 'totp_required');
    expectError(await login({ code, totp: '' }), 403, 'totp_required');
    expectError(await pair(code), 403, 'totp_required');
    const waiting = await audit('outcome=failed&entity=device&limit=3');
    assert.deepEqual(waiting.map((x) => [x.operation, x.deviceId, x.entityId, x.summary]),
      ['pair', 'web-login', 'web-login'].map((op) => [op, '', '', '{"reason":"totp_required"}']), '記下原因，不記配對碼');
    // 配對碼錯誤時不透露有沒有啟用兩步驟驗證
    expectError(await login({ code: 'WRNG-CODE', totp: '000000' }), 401, 'invalid_code');
    const bad = await login({ code, totp: wrong(secret) });
    expectError(bad, 403, 'totp_invalid');
    assert.equal(bad.cookie, undefined);

    const digits = await next();
    const web = await login({ code, totp: digits });
    assert.equal(web.status, 200, JSON.stringify(web.json));
    assert.ok(web.cookie);
    const again = await newCode('admin');
    expectError(await login({ code: again, totp: digits }), 403, 'totp_invalid');
    const app = ok(await pair(again, { recoveryCode: recovery[0].toLowerCase().replace('-', ' ') }));
    assert.equal(app.role, 'admin');
    const third = await newCode('admin');
    expectError(await pair(third, { recoveryCode: recovery[0] }), 403, 'totp_invalid');
    assert.equal(ok(await asAdmin('GET', 'admin/totp')).recoveryCodesLeft, 9);

    // 駕駛與檢視者的配對不需要第二步；舊版 App 可以先以檢視者配對，再由管理員提升
    const old = ok(await pair(await newCode('viewer')));
    assert.equal(ok(await asAdmin('PATCH', `admin/devices/${old.deviceId}`, { role: 'admin' })).role, 'admin');

    const [appLog] = await audit(`entity=device&operation=pair&id=${app.deviceId}`);
    assert.equal(JSON.parse(appLog.summary).factor, 'recovery');
    const [webLog] = await audit(`entity=device&operation=web-login&id=${web.json.deviceId}`);
    assert.equal(JSON.parse(webLog.summary).factor, 'totp');
    const failed = await audit('outcome=failed&entity=device&limit=3');
    assert.ok(failed.every((x) => JSON.parse(x.summary).reason === 'totp_invalid'), JSON.stringify(failed));
    for (const d of [web.json.deviceId, app.deviceId, old.deviceId]) assert.equal((await asAdmin('DELETE', `admin/devices/${d}`)).status, 204);
  });

  await t.test('1.3.0 兩步驟驗證：敏感操作要在 15 分鐘內驗證過；一般操作與撤銷不受影響', async () => {
    // 一台從沒驗證過的管理員（以檢視者配對再提升）
    const d = ok(await pair(await newCode('viewer'), { deviceName: '沒驗證過的管理員' }));
    const target = ok(await pair(await newCode('viewer'), { deviceName: '提升的對象' }));
    ok(await asAdmin('PATCH', `admin/devices/${d.deviceId}`, { role: 'admin' }));
    const call = (method, path, body) => api(method, path, { token: d.token, body });
    const sensitive = [
      ['POST', 'admin/pairing-codes', { role: 'admin' }], ['PATCH', `admin/devices/${target.deviceId}`, { role: 'admin' }],
      ['GET', 'admin/audit/export'], ['GET', 'admin/reports/export?kind=trips&from=1767225600000&to=1769904000000&tz=Asia%2FTaipei'], ['GET', 'admin/history?pii=1'],
    ];
    for (const [m, p, b] of sensitive) expectError(await call(m, p, b), 403, 'reauth_required');
    assert.equal(ok(await asAdmin('GET', 'admin/devices')).devices.find((x) => x.deviceId === target.deviceId).role, 'viewer');
    // 一般操作照常：駕駛配對碼、改成駕駛、查詢、改名、撤銷
    const viewerCode = ok(await call('POST', 'admin/pairing-codes', { role: 'viewer' }));
    assert.equal((await call('DELETE', `admin/pairing-codes/${viewerCode.id}`)).status, 204);
    for (const p of ['admin/history', 'admin/audit', 'admin/records?entity=trip', 'admin/health', 'admin/devices']) ok(await call('GET', p));

    for (const body of [{}, { totp: '12345' }, { totp: wrong(secret) }]) {
      assert.equal((await call('POST', 'admin/totp/verify', body)).status, 403, JSON.stringify(body));
    }
    assert.equal(ok(await call('GET', 'admin/totp')).verifiedUntil, null);
    const v = ok(await call('POST', 'admin/totp/verify', { recoveryCode: recovery[5] }));
    assert.ok(v.verifiedUntil > Date.now() + 14 * 60000 && v.verifiedUntil < Date.now() + 16 * 60000);
    for (const [m, p, b] of sensitive) assert.equal((await fetch(`${base}/api/v1/${p}`, { method: m, headers: { Authorization: `Bearer ${d.token}`, 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined })).status, 200, p);
    const [report] = await audit(`entity=report&operation=export&deviceId=${d.deviceId}`);
    assert.equal(JSON.parse(report.summary).kind, 'trips');

    // 撤銷不需要再驗證；重新配對不沿用之前的驗證
    assert.equal((await call('DELETE', `admin/devices/${target.deviceId}`)).status, 204);
    assert.equal((await asAdmin('DELETE', `admin/devices/${d.deviceId}`)).status, 204);
    const back = ok(await pair(await newCode('viewer'), { deviceId: d.deviceId }));
    ok(await asAdmin('PATCH', `admin/devices/${d.deviceId}`, { role: 'admin' }));
    expectError(await api('GET', 'admin/audit/export', { token: back.token }), 403, 'reauth_required');
    assert.equal((await asAdmin('DELETE', `admin/devices/${d.deviceId}`)).status, 204);
  });

  await t.test('1.3.0 兩步驟驗證：驗證碼連續錯 5 次後鎖住（恢復碼仍可使用並解除）；同時送出很多次也不會超過', async () => {
    const guess = wrong(secret);
    const burst = await Promise.all(Array.from({ length: 12 }, () => asAdmin('POST', 'admin/totp/verify', { totp: guess })));
    const count = (code) => burst.filter((r) => r.json.error.code === code).length;
    assert.deepEqual([count('totp_invalid'), count('rate_limited')], [5, 7]);
    const failures = async () => ok(await asAdmin('GET', 'admin/health')).sync.failedLogins24h;
    const before = await failures();
    const right = await next();
    const locked = await asAdmin('POST', 'admin/totp/verify', { totp: right });
    expectError(locked, 429, 'rate_limited');
    assert.ok(Number(locked.headers.get('retry-after')) > 0 && Number(locked.headers.get('retry-after')) <= 900);
    // 一般的登入與同步不受影響
    const viewer = ok(await pair(await newCode('viewer')));
    assert.equal((await api('GET', 'snapshot', { token: viewer.token })).status, 200);
    assert.equal((await asAdmin('DELETE', `admin/devices/${viewer.deviceId}`)).status, 204);
    ok(await asAdmin('POST', 'admin/totp/verify', { recoveryCode: recovery[1] }));
    ok(await asAdmin('POST', 'admin/totp/verify', { totp: right }));
    assert.equal(await failures(), before, '通過之後，之前的失敗仍計入主機健康');
  });

  await t.test('1.3.0 兩步驟驗證：管理驗證器都要帶驗證碼；新增第二個、移除、重新產生恢復碼、停用', async () => {
    const ops = [['authenticators', { label: '乙' }], [`authenticators/${uuid()}/remove`, {}], ['recovery-codes', {}], ['disable', {}]];
    expectError(await asAdmin('POST', 'admin/totp/authenticators', { label: '乙' }), 403, 'totp_required');
    for (const [p, b] of [ops[2], ops[3]]) expectError(await asAdmin('POST', `admin/totp/${p}`, b), 403, 'totp_required');
    const [a] = ok(await asAdmin('GET', 'admin/totp')).authenticators;
    expectError(await asAdmin('POST', `admin/totp/authenticators/${a.id}/remove`, { recoveryCode: recovery[2] }), 409, 'last_authenticator');
    expectError(await asAdmin('POST', `admin/totp/authenticators/${uuid()}/remove`, { recoveryCode: recovery[2] }), 404, 'not_found');

    const b = ok(await asAdmin('POST', 'admin/totp/authenticators', { label: '乙', recoveryCode: recovery[2] }));
    const nextB = codeSource(b.secret);
    const added = ok(await asAdmin('POST', `admin/totp/authenticators/${b.id}/confirm`, { totp: await nextB() }));
    assert.equal(added.recoveryCodes, null, '恢復碼不變');
    assert.equal(added.recoveryCodesLeft, 6);
    assert.deepEqual(added.authenticators.map((x) => x.label), ['管理員: 甲的手機', '乙']);
    // 任何一個都能通過；移除甲（以乙的驗證碼）後甲的驗證碼失效
    const removed = ok(await asAdmin('POST', `admin/totp/authenticators/${a.id}/remove`, { totp: await nextB() }));
    assert.deepEqual(removed.authenticators.map((x) => x.id), [b.id]);
    expectError(await asAdmin('POST', 'admin/totp/verify', { totp: totpAt(secret, Date.now() + 30000) }), 403, 'totp_invalid');

    const fresh = ok(await asAdmin('POST', 'admin/totp/recovery-codes', { recoveryCode: recovery[3] })).recoveryCodes;
    assert.equal(fresh.length, 10);
    expectError(await asAdmin('POST', 'admin/totp/verify', { recoveryCode: recovery[4] }), 403, 'totp_invalid');
    const health = ok(await asAdmin('GET', 'admin/health'));
    const { https: _https, requireHttps: _requireHttps, ...twoStep } = health.security;
    assert.deepEqual(twoStep, { totp: true, authenticators: 1, recoveryCodesLeft: 10 });
    assert.ok(!health.issues.some((i) => /totp|recovery/.test(i.code)));

    const off = ok(await asAdmin('POST', 'admin/totp/disable', { recoveryCode: fresh[0] }));
    assert.deepEqual([off.enabled, off.authenticators, off.recoveryCodesLeft], [false, [], 0]);
    assert.ok(ok(await asAdmin('GET', 'admin/health')).issues.some((i) => i.code === 'totp-off' && i.severity === 'info'));
    const web = await login({ code: await newCode('admin') });
    assert.equal(web.status, 200, '停用後恢復原本的登入方式');
    assert.equal((await asAdmin('DELETE', `admin/devices/${web.json.deviceId}`)).status, 204);

    // 稽核：每一步都有，不含密鑰、驗證碼與恢復碼
    const log = await audit('entity=totp&limit=100');
    assert.deepEqual(log.filter((x) => x.outcome === 'ok' && x.operation !== 'verify').map((x) => x.operation), ['disable', 'recovery-new', 'delete', 'create', 'enable']);
    assert.ok(log.some((x) => x.operation === 'verify' && x.outcome === 'failed'));
    const everything = JSON.stringify([await audit('limit=500'), ok(await asAdmin('GET', 'admin/devices'))]);
    for (const s of [secret, b.secret, ...recovery, ...fresh, guessless(recovery)]) assert.ok(!everything.includes(s));
  });
}

/** 沒有連字號的寫法也不能出現。 */
const guessless = (codes) => codes[0].replace('-', '');

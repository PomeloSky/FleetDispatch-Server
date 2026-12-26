// 兩步驟驗證（1.3.0，docs/two-step.md）需要改時間、重新啟動或看資料庫的部分：登記逾時、再驗證到期、部署設定的救援、秘密的保存方式。
// 在本機的暫存資料夾啟動主機（Docker／Node 與 PHP＋SQLite；不連任何正式主機）：
//   node --test conformance/two-step-local.test.mjs（沒有 php 時略過 PHP 版；FD_LOCAL_VARIANTS=node 或 php 只執行一種）

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { codeSource, totpAt } from './two-step-suite.mjs';

const SETUP = 'two-step-test-setup-token';
const uuid = () => crypto.randomUUID().toUpperCase();
const hasPhp = spawnSync('php', ['-r', 'exit(extension_loaded("pdo_sqlite") ? 0 : 1);']).status === 0;
const only = (process.env.FD_LOCAL_VARIANTS ?? 'node,php').split(',').map((s) => s.trim()).filter(Boolean);

const VARIANTS = {
  node: (dir, port, suspended) => spawn(process.execPath, ['docker/src/server.ts'], {
    env: { ...process.env, FD_DATA_DIR: dir, FD_HOST: '127.0.0.1', FD_PORT: String(port), FD_SETUP_TOKEN: SETUP, FD_TOTP_DISABLED: suspended ? '1' : '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }),
  php: (dir, port, suspended, app = 'php') => {
    const config = join(dir, 'config.php');
    writeFileSync(config, `<?php\nreturn ['setup_token' => '${SETUP}', 'db' => ['dsn' => 'sqlite:${join(dir, 'fleetdispatch.sqlite')}'], 'totp_disabled' => ${suspended}];\n`);
    return spawn('php', ['-S', `127.0.0.1:${port}`, `${app}/public/index.php`], { env: { ...process.env, FD_PHP_CONFIG: config }, stdio: ['ignore', 'pipe', 'pipe'] });
  },
};

async function withServer(start, fn) {
  const port = 22000 + Math.floor(Math.random() * 400);
  const child = start(port);
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const call = async (method, path, token, body, headers = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}/api/v1/${path}`, {
      method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    return { status: r.status, json: text.startsWith('{') ? JSON.parse(text) : text };
  };
  try {
    let ready = false;
    for (let i = 0; i < 100 && !ready; i++) {
      ready = await call('GET', 'info').then((r) => r.status === 200, () => false);
      if (!ready) await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(ready, '主機沒有啟動：' + log);
    return await fn(call, () => log);
  } catch (e) {
    console.error(log);
    throw e;
  } finally {
    await new Promise((resolve) => {
      child.once('exit', resolve);
      child.kill('SIGTERM');
    });
  }
}

const sql = (dir, text, params = []) => {
  const db = new DatabaseSync(join(dir, 'fleetdispatch.sqlite'), { timeout: 5000 });
  const rows = /^SELECT/.test(text) ? db.prepare(text).all(...params) : (db.prepare(text).run(...params), []);
  db.close();
  return rows;
};
const code = (r) => [r.status, r.json?.error?.code];

for (const [variant, start] of Object.entries(VARIANTS)) {
  const skip = !only.includes(variant) ? `FD_LOCAL_VARIANTS=${only.join(',')}` : variant === 'php' && !hasPhp ? '沒有 php 或 pdo_sqlite' : false;

  test(`兩步驟驗證：同時啟用時只有一個登記生效，沒有第二步的登記不會留下來（${variant}）`, { skip }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fd-totp-first-'));
    try {
      await withServer((port) => start(dir, port, false), async (call) => {
        const pair = async (code, deviceName) => (await call('POST', 'pair', null, { code, deviceId: uuid(), deviceName, platform: 'ios' })).json.token;
        const admins = [await pair(SETUP, '甲')];
        for (const name of ['乙', '丙', '丁']) admins.push(await pair((await call('POST', 'admin/pairing-codes', admins[0], { role: 'admin' })).json.code, name));
        for (let round = 0; round < 5; round++) {
          sql(dir, 'DELETE FROM fd_totp');
          sql(dir, 'DELETE FROM fd_recovery_codes');
          const enrolled = await Promise.all(admins.slice(0, 3).map((t) => call('POST', 'admin/totp/authenticators', t, { label: '同時' })));
          const confirm = (i) => call('POST', `admin/totp/authenticators/${enrolled[i].json.id}/confirm`, admins[i], { totp: totpAt(enrolled[i].json.secret, Date.now()) });
          const [late, ...confirmed] = await Promise.all([call('POST', 'admin/totp/authenticators', admins[3], { label: '太晚' }), confirm(0), confirm(1), confirm(2)]);
          assert.deepEqual(confirmed.map((r) => r.status).sort(), [200, 404, 404], JSON.stringify(confirmed.map(code)));
          assert.equal(confirmed.find((r) => r.status === 200).json.recoveryCodes.length, 10);
          assert.ok(late.status === 200 || code(late)[1] === 'totp_required', JSON.stringify(late.json));
          assert.equal(sql(dir, 'SELECT * FROM fd_totp').length, 1, '只剩生效的那一個');
        }
        // 恢復碼的次數限制（同一個來源 10 次）在同時送出很多請求時也準確；通過的不算失敗
        const burst = await Promise.all(Array.from({ length: 30 }, () => call('POST', 'admin/totp/verify', admins[0], { recoveryCode: 'AAAAA-AAAAA' })));
        const count = (c) => burst.filter((r) => r.json.error.code === c).length;
        assert.deepEqual([count('totp_invalid'), count('rate_limited')], [10, 20]);

        // 配對碼正確、沒有帶第二步：留下稽核，每小時最多 20 筆，不含配對碼
        sql(dir, 'DELETE FROM fd_attempts');
        await call('POST', 'admin/totp/verify', admins[0], { totp: '1' });
        sql(dir, 'UPDATE fd_devices SET mfa_at = ?', [Date.now()]);
        const made = (await call('POST', 'admin/pairing-codes', admins[0], { role: 'admin' })).json.code;
        for (let i = 0; i < 25; i++) assert.deepEqual(code(await call('POST', 'pair', null, { code: made, deviceId: uuid(), deviceName: '戊', platform: 'ios' })), [403, 'totp_required']);
        const waiting = sql(dir, `SELECT operation, device_name, outcome, summary FROM fd_audit WHERE summary LIKE '%totp_required%'`);
        assert.equal(waiting.length, 20);
        assert.deepEqual({ ...waiting[0] }, { operation: 'pair', device_name: '戊', outcome: 'failed', summary: '{"reason":"totp_required"}' });
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test(`兩步驟驗證：登記逾時、再驗證到期、秘密的保存方式、部署設定的救援（${variant}）`, { skip }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fd-totp-'));
    try {
      let token, secret, recovery;
      await withServer((port) => start(dir, port, false), async (call, log) => {
        token = (await call('POST', 'pair', null, { code: SETUP, deviceId: uuid(), deviceName: '管理員', platform: 'ios' })).json.token;
        const late = (await call('POST', 'admin/totp/authenticators', token, { label: '太慢' })).json;
        sql(dir, 'UPDATE fd_totp SET created_at = created_at - ?', [20 * 60000]);
        assert.deepEqual(code(await call('POST', `admin/totp/authenticators/${late.id}/confirm`, token, { totp: totpAt(late.secret, Date.now()) })), [404, 'not_found'], '登記超過 15 分鐘');

        const e = (await call('POST', 'admin/totp/authenticators', token, { label: '甲' })).json;
        assert.equal(sql(dir, 'SELECT * FROM fd_totp').length, 1, '逾時的登記已刪除');
        secret = e.secret;
        const next = codeSource(secret);
        recovery = (await call('POST', `admin/totp/authenticators/${e.id}/confirm`, token, { totp: await next() })).json.recoveryCodes;

        assert.equal((await call('POST', 'admin/pairing-codes', token, { role: 'admin' })).status, 200, '剛驗證過');
        sql(dir, 'UPDATE fd_devices SET mfa_at = mfa_at - ?', [20 * 60000]);
        assert.deepEqual(code(await call('POST', 'admin/pairing-codes', token, { role: 'admin' })), [403, 'reauth_required'], '超過 15 分鐘');
        assert.equal((await call('POST', 'admin/totp/verify', token, { recoveryCode: recovery[0] })).status, 200);
        assert.equal((await call('POST', 'admin/pairing-codes', token, { role: 'admin' })).status, 200);

        // 沒有可以使用的管理員時（權杖都到期），設定碼也需要第二步
        sql(dir, 'UPDATE fd_devices SET token_expires_at = 1');
        const setup = { code: SETUP, deviceId: uuid(), deviceName: '救援', platform: 'ios' };
        assert.deepEqual(code(await call('POST', 'pair', null, setup)), [403, 'totp_required']);
        const back = await call('POST', 'pair', null, { ...setup, recoveryCode: recovery[1] });
        assert.equal(back.status, 200, JSON.stringify(back.json));
        token = back.json.token;

        // 資料庫沒有恢復碼的原文；日誌沒有密鑰、驗證碼、恢復碼與權杖
        const file = readFileSync(join(dir, 'fleetdispatch.sqlite'), 'latin1');
        for (const c of recovery) assert.ok(!file.includes(c) && !file.includes(c.replace('-', '')) && !log().includes(c));
        for (const s of [secret, token, SETUP]) assert.ok(!log().includes(s), '日誌不含秘密');
      });

      // 驗證器與恢復碼都遺失：管理部署設定的人暫停要求 → 登入 → 停用 → 恢復設定
      sql(dir, 'UPDATE fd_devices SET token_expires_at = 1');
      await withServer((port) => start(dir, port, true), async (call) => {
        const r = await call('POST', 'pair', null, { code: SETUP, deviceId: uuid(), deviceName: '救援二', platform: 'ios' });
        assert.equal(r.status, 200, JSON.stringify(r.json));
        token = r.json.token;
        const status = (await call('GET', 'admin/totp', token)).json;
        assert.deepEqual([status.enabled, status.suspended], [true, true]);
        const health = (await call('GET', 'admin/health', token)).json;
        assert.equal(health.security.totp, false);
        assert.ok(health.issues.some((i) => i.code === 'totp-suspended' && i.severity === 'warning'));
        assert.equal((await call('POST', 'admin/pairing-codes', token, { role: 'admin' })).status, 200);
        assert.equal((await call('POST', 'admin/totp/disable', token, {})).json.enabled, false);
      });
      await withServer((port) => start(dir, port, false), async (call) => {
        assert.equal((await call('GET', 'admin/totp', token)).json.enabled, false);
        assert.equal((await call('POST', 'admin/pairing-codes', token, { role: 'admin' })).status, 200);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('PHP 版沒有上傳 vendor 資料夾：其他功能照常，設定兩步驟驗證時說明原因', { skip: !only.includes('php') || !hasPhp }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fd-totp-vendor-'));
  try {
    cpSync('php', join(dir, 'php'), { recursive: true });
    rmSync(join(dir, 'php', 'vendor'), { recursive: true });
    await withServer((port) => VARIANTS.php(dir, port, false, join(dir, 'php')), async (call) => {
      const token = (await call('POST', 'pair', null, { code: SETUP, deviceId: uuid(), deviceName: '管理員', platform: 'ios' })).json.token;
      assert.equal((await call('GET', 'snapshot', token)).status, 200);
      assert.equal((await call('GET', 'admin/totp', token)).json.enabled, false);
      const r = await call('POST', 'admin/totp/authenticators', token, { label: '甲' });
      assert.equal(r.status, 500);
      assert.match(r.json.error.message, /vendor/);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

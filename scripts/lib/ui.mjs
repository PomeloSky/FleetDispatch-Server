// 網頁管理瀏覽器實測的共用工具（check-admin-host.mjs、check-admin-responsive.mjs）。只對本機新建、空的主機執行。
import { mkdirSync } from 'node:fs';

const APPLE = 978307200;
export const nowApple = () => Date.now() / 1000 - APPLE;
export const uuid = () => crypto.randomUUID().toUpperCase();

export async function start(name) {
  const [BASE, SETUP, SHOTS = 'admin-ui-shots'] = process.argv.slice(2);
  if (!BASE || !SETUP) {
    console.error(`用法：node scripts/${name}.mjs <主機網址> <設定碼> [截圖資料夾]（通常由 scripts/check-ui.sh 執行）`);
    process.exit(2);
  }
  const { chromium } = await import('playwright').catch(() => {
    console.error('找不到 playwright：請用 scripts/check-ui.sh 執行。');
    process.exit(2);
  });
  mkdirSync(SHOTS, { recursive: true });
  const problems = [];
  const consoleErrors = [];
  const check = (ok, msg) => {
    if (!ok) problems.push(msg);
    console.log(ok ? '  ✓' : '  ✗', msg);
  };
  const browser = await chromium.launch();
  const open = async (options = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'zh-TW', timezoneId: 'Asia/Taipei', ...options });
    const page = await ctx.newPage();
    page.setDefaultTimeout(10000);
    page.on('console', (m) => { if (m.type() === 'error' && !/status of 4\d\d/.test(m.text())) consoleErrors.push(m.text()); });
    page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));
    page.on('dialog', (d) => d.accept());
    return { ctx, page };
  };
  /** 重新載入並切換到某個畫面。 */
  const go = async (page, hash) => {
    await page.goto('about:blank');
    await page.goto(`${BASE}/admin${hash}`);
    await page.waitForSelector('#panel section.card, #panel .banner');
    await page.waitForTimeout(150);
  };
  /** 以設定碼建立第一位管理員（這個瀏覽器）。 */
  const setup = async (page) => {
    await page.goto(`${BASE}/admin`);
    await page.getByLabel('設定碼').fill(SETUP);
    await page.getByRole('button', { name: '建立管理員' }).click();
    await page.waitForSelector('nav.side');
  };
  /** 以這個瀏覽器的登入呼叫 API（Cookie＋CSRF 權杖）。 */
  const webApi = (page, method, path, body) => page.evaluate(async ([m, p, b]) => {
    const root = document.documentElement.dataset.base + '/api/v1/';
    const s = await (await fetch(root + 'session')).json();
    const r = await fetch(root + p, { method: m, headers: { 'X-FleetDispatch-CSRF': s.web.csrfToken, ...(b ? { 'Content-Type': 'application/json' } : {}) }, body: b ? JSON.stringify(b) : undefined });
    const text = await r.text();
    return text ? JSON.parse(text) : null;
  }, [method, path, body]);
  /** 配對一台 App，回傳以它的權杖呼叫 API 的函式。 */
  const pairApp = async (page, role, deviceName, platform, client) => {
    const { code } = await webApi(page, 'POST', 'admin/pairing-codes', { role });
    const paired = await (await fetch(`${BASE}/api/v1/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, deviceId: uuid(), deviceName, platform }) })).json();
    return async (method, path, body) => {
      const r = await fetch(`${BASE}/api/v1/${path}`, { method, headers: { Authorization: `Bearer ${paired.token}`, 'Content-Type': 'application/json', ...(client ? { 'X-FleetDispatch-Client': client } : {}) }, body: body ? JSON.stringify(body) : undefined });
      return r.status === 204 ? null : r.json();
    };
  };
  const event = (entity, payload, operation = 'create') => ({ id: uuid(), timestamp: payload.lastModifiedAt, actor: 'ui-test', entity, operation, entityID: payload.entityUUID, payloadJSON: JSON.stringify(payload) });
  const shot = (page, file) => page.screenshot({ path: `${SHOTS}/${file}.png`, fullPage: true });
  const finish = async () => {
    check(consoleErrors.length === 0, `主控台沒有錯誤${consoleErrors.length ? '：' + consoleErrors.join(' | ') : ''}`);
    await browser.close();
    console.log(problems.length ? `失敗 ${problems.length} 項` : '全部通過');
    process.exit(problems.length ? 1 : 0);
  };
  return { BASE, SETUP, check, open, go, setup, webApi, pairApp, event, shot, finish };
}

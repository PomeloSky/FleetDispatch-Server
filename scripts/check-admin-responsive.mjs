// 手機與平板的瀏覽器實測（1.3.0）：導覽、表格、表單、鍵盤與對話框。由 scripts/check-ui.sh 執行；只對本機新建、空的主機執行。
import { nowApple, start, uuid } from './lib/ui.mjs';

const { BASE, check, open, go, setup, pairApp, event, shot, finish } = await start('check-admin-responsive');
const { ctx, page } = await open();
await setup(page);

const app = await pairApp(page, 'admin', '管理員的手機（名稱很長的裝置，用來檢查換行）', 'ios', 'app/8.2.0+21; ios/19.1');
const t = nowApple();
const vehicle = { entityUUID: uuid(), plateNumber: 'RSP-0001', vehicleType: 'car', fuelType: 'gas', brand: 'Toyota', modelYear: 2022, vin: 'JTDBR32E720012345', custodian: '王小明', isElectric: false, lastModifiedAt: t - 100 };
const driver = { entityUUID: uuid(), name: '名字很長的駕駛人歐陽大明', licenseNumber: 'A123456789', phoneNumber: '0912345678', notes: '', lastModifiedAt: t - 90 };
const trip = { entityUUID: uuid(), vehiclePlateNumber: 'RSP-0001', driver: driver.name, driverEntityUUID: driver.entityUUID, startTime: t - 80, odometerStart: 100, isCompleted: false,
  origin: '桃園國際機場第二航廈', destinations: ['臺北市政府', '新北市政府'], mission: '接送客戶與文件遞送', lastModifiedAt: t - 80 };
const pushed = await app('POST', 'events', { events: [event('vehicle', vehicle), event('driver', driver), event('trip', trip)] });
check(pushed.results.every((r) => r.status === 'applied'), `準備資料（${pushed.results.map((r) => r.status).join('、')}）`);

const PAGES = ['overview', 'drivers', 'devices', 'vehicles', 'trips', 'requests', 'inspections', 'workorders', 'maintenance', 'maintitems', 'parts', 'locations', 'reports', 'history', 'audit',
  'codes', 'settings', 'health', 'sessions', 'twostep', `r/trip/${trip.entityUUID}`, `r/vehicle/${vehicle.entityUUID}`];
const state = await ctx.storageState();
const SIZES = [['320×568', 320, 568], ['390×844', 390, 844], ['手機橫向 844×390', 844, 390], ['820×1180', 820, 1180], ['1280×800', 1280, 800]];

/** 目前畫面的排版問題。 */
const layout = (p, touch) => p.evaluate((isTouch) => {
  const out = [];
  const width = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth > width + 1) out.push(`整頁可以橫向捲動 ${document.documentElement.scrollWidth - width}px`);
  const visible = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
  const scroller = (e) => { for (let x = e.parentElement; x && x !== document.body; x = x.parentElement) if (/auto|scroll/.test(getComputedStyle(x).overflowX) && x.scrollWidth > x.clientWidth) return true; return false; };
  const name = (e) => `${e.tagName.toLowerCase()}「${(e.textContent || e.getAttribute('aria-label') || e.id).trim().slice(0, 12)}」`;
  const root = document.querySelector('dialog[open]') ?? document.querySelector('#app');
  for (const e of root.querySelectorAll('button, input, select, textarea, a, summary')) {
    if (!visible(e)) continue;
    const r = e.getBoundingClientRect();
    if ((r.right > width + 1 || r.left < -1) && !scroller(e)) out.push(`${name(e)} 超出畫面`);
    if (!isTouch) continue;
    const control = e.matches('button, .btn, select, textarea, input, nav a, summary');
    const target = e.matches('input[type=checkbox], input[type=radio]') ? e.closest('label') || e : e;
    const h = target.getBoundingClientRect().height;
    if (control && h < 40) out.push(`${name(e)} 高度只有 ${Math.round(h)}px`);
    if (e.matches('input:not([type=checkbox]):not([type=radio]), select, textarea') && parseFloat(getComputedStyle(e).fontSize) < 16) out.push(`${name(e)} 字太小，iOS 會放大畫面`);
  }
  // 手機寬度的表格是卡片：內容不能被裁掉或要橫向捲動
  for (const e of document.querySelectorAll('#app .tablewrap')) {
    if (width <= 640 && e.scrollWidth > e.clientWidth + 1) out.push(`表格比畫面寬 ${e.scrollWidth - e.clientWidth}px`);
  }
  return [...new Set(out)];
}, touch);

await Promise.all(SIZES.map(async ([label, width, height]) => {
  const touch = width < 1000;
  const { ctx: c, page: p } = await open({ viewport: { width, height }, storageState: state, hasTouch: touch, isMobile: touch, deviceScaleFactor: 1 });
  const bad = [];
  for (const id of PAGES) {
    await go(p, '#' + id);
    for (const s of await layout(p, touch)) bad.push(`${id.slice(0, 12)}：${s}`);
    // 側欄（窄螢幕是橫向捲動）：目前的項目看得到
    const seen = await p.evaluate(() => {
      const a = document.querySelector('nav.side a[aria-current="page"]');
      const r = a?.getBoundingClientRect(), n = a?.closest('nav').getBoundingClientRect();
      return !!r && r.left >= n.left - 1 && r.right <= n.right + 1 && r.top >= 0 && r.bottom <= innerHeight;
    });
    if (!seen) bad.push(`${id.slice(0, 12)}：看不到目前的導覽項目`);
    if (['devices', 'trips', 'twostep', 'health'].includes(id)) await shot(p, `40-${width}x${height}-${id}`);
  }
  check(bad.length === 0, `${label}：${PAGES.length} 個畫面的導覽、表格與表單${bad.length ? '\n      ' + [...new Set(bad)].slice(0, 40).join('\n      ') : ''}`);

  // 對話框：放得進畫面、可以捲動到動作按鈕、鍵盤操作（Tab 不會跑出去、Esc 關閉、焦點回到原本的按鈕）
  await go(p, `#r/trip/${trip.entityUUID}`);
  const opener = p.getByRole('button', { name: '回車', exact: true });
  await opener.focus();
  await p.keyboard.press('Enter');
  await p.waitForSelector('dialog[open]');
  const box = await p.locator('dialog[open]').boundingBox();
  check(box.x >= 0 && box.y >= 0 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1, `${label}：對話框在畫面內`);
  const inside = await layout(p, touch);
  check(inside.length === 0, `${label}：對話框的欄位與按鈕${inside.length ? '：' + inside.join('、') : ''}`);
  const outside = await (async () => {
    for (let i = 0; i < 25; i++) {
      await p.keyboard.press('Tab');
      const where = await p.evaluate(() => (document.activeElement === document.body ? 'browser' : document.activeElement.closest('dialog') ? 'dialog' : 'page'));
      if (where === 'page') return true;
    }
    return false;
  })();
  check(!outside, `${label}：Tab 不會跑到對話框後面`);
  // 螢幕鍵盤出現時（可以看到的高度變小）：輸入中的欄位與動作按鈕都到得了
  if (touch) {
    await p.setViewportSize({ width, height: Math.max(220, Math.round(height * 0.5)) });
    const input = p.locator('dialog[open] input:visible').last();
    await input.focus();
    await input.scrollIntoViewIfNeeded();
    const reach = await p.evaluate(() => {
      const inView = (e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight + 1; };
      const field = inView(document.activeElement);
      const button = [...document.querySelectorAll('dialog[open] .btn')].pop();
      button.scrollIntoView({ block: 'nearest' });
      return [field, inView(button)];
    });
    check(reach.every(Boolean), `${label}：螢幕鍵盤出現時，欄位與按鈕都看得到`);
    await shot(p, `41-${width}x${height}-keyboard`);
    await p.setViewportSize({ width, height });
  }
  await p.keyboard.press('Escape');
  await p.waitForSelector('dialog[open]', { state: 'detached' });
  check(await p.evaluate(() => document.activeElement?.textContent === '回車'), `${label}：關閉後焦點回到「回車」`);
  await c.close();
}));

console.log('鍵盤導覽');
await go(page, '#overview');
await page.keyboard.press('Tab');
check(await page.evaluate(() => document.activeElement.textContent) === '跳到內容', '第一個 Tab 是「跳到內容」');
await page.keyboard.press('Enter');
check(await page.evaluate(() => document.activeElement.id) === 'panel', '跳過導覽，焦點在內容');
await page.locator('#nav-devices').focus();
await page.keyboard.press('Enter');
await page.waitForFunction(() => document.querySelector('#nav-devices').getAttribute('aria-current') === 'page' && document.querySelector('#panel h2')?.textContent.startsWith('裝置'));
check(true, '以鍵盤切換畫面');
const outline = await page.evaluate(() => getComputedStyle(document.querySelector('#nav-devices:focus-visible') ?? document.body).outlineStyle);
check(outline === 'solid', '看得到鍵盤焦點');

console.log('登入頁');
for (const [width, height] of [[320, 568], [844, 390]]) {
  const { ctx: c, page: p } = await open({ viewport: { width, height }, hasTouch: true, isMobile: true });
  await p.goto(`${BASE}/admin`);
  await p.waitForSelector('#login-code');
  const bad = await layout(p, true);
  check(bad.length === 0, `登入頁 ${width}×${height}${bad.length ? '：' + bad.join('、') : ''}`);
  await c.close();
}

await finish();

// 兩步驟驗證（1.3.0）的瀏覽器實測：設定（QR Code、第一組驗證碼、恢復碼）、登入的第二步、敏感操作的再驗證、停用。
// 由 scripts/check-ui.sh 執行；只對本機新建、空的主機執行。
import qrcode from 'qrcode-generator';

import { codeSource } from '../conformance/two-step-suite.mjs';
import { start } from './lib/ui.mjs';

/** 以同一個套件重新產生 QR Code，與畫面比對（實際掃描由實機驗收）。 */
function qrPath(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text, 'Byte');
  qr.make();
  let d = '';
  for (let y = 0; y < qr.getModuleCount(); y++) for (let x = 0; x < qr.getModuleCount(); x++) if (qr.isDark(y, x)) d += `M${x + 4} ${y + 4}h1v1h-1z`;
  return d;
}

const { BASE, check, open, go, setup, webApi, shot, finish } = await start('check-admin-twostep');
const { page } = await open();
await setup(page);
/** 按「完成」之後會重新載入這個畫面：等新的內容，不要檢查到舊的或載入中的畫面。 */
const done = async () => {
  await Promise.all([page.waitForResponse((r) => r.request().method() === 'GET' && r.url().endsWith('/admin/totp')), page.getByRole('button', { name: '完成' }).click()]);
  await page.waitForSelector('#panel tbody tr');
};
const loginCodes = [];
for (let i = 0; i < 2; i++) loginCodes.push((await webApi(page, 'POST', 'admin/pairing-codes', { role: 'admin' })).code);

console.log('設定');
await go(page, '#health');
check(await page.getByText('建議啟用兩步驟驗證').isVisible(), '主機健康建議啟用');
await go(page, '#twostep');
check(await page.getByText('未啟用').isVisible(), '顯示未啟用');
await page.getByLabel('驗證器的名稱').fill('甲的手機');
// 連按兩次只登記一次
let enrolls = 0;
page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/admin/totp/authenticators')) enrolls++; });
const [enrolled] = await Promise.all([page.waitForResponse((r) => r.url().endsWith('/admin/totp/authenticators')), page.getByRole('button', { name: '開始設定' }).dblclick()]);
const { uri } = await enrolled.json();
await page.waitForSelector('dialog svg.qr');
check(enrolls === 1, '連按兩次只登記一次');
const secret = (await page.locator('code.secret').textContent()).replace(/\s/g, '');
check(/^[A-Z2-7]{32}$/.test(secret), '顯示可以手動輸入的密鑰');
const next = codeSource(secret);
const expected = qrPath(uri);
check(await page.evaluate((d) => document.querySelector('svg.qr path').getAttribute('d') === d && document.querySelector('svg.qr rect').getAttribute('fill') === '#fff', expected), 'QR Code 的內容是這組密鑰，白底');
await shot(page, '30-twostep-enroll');
await page.getByLabel('驗證碼', { exact: true }).fill('000000');
await page.getByRole('button', { name: '啟用', exact: true }).click();
check(await page.getByText(/驗證碼不符/).isVisible({ timeout: 3000 }).catch(() => false) || (await page.waitForSelector('text=驗證碼不符').then(() => true)), '錯誤的驗證碼顯示原因');
await page.getByLabel('驗證碼', { exact: true }).fill(await next());
await page.keyboard.press('Enter');
await page.waitForSelector('ul.recovery');
const codes = await page.locator('ul.recovery li').allTextContents();
check(codes.length === 10, '顯示 10 組恢復碼');
await page.keyboard.press('Escape');
check(await page.locator('ul.recovery').isVisible(), '還沒確認保存之前不能以 Esc 關閉');
check(await page.getByRole('button', { name: '完成' }).isDisabled(), '還沒確認保存之前不能按完成');
await page.evaluate(() => { location.hash = '#health'; });
await page.waitForTimeout(500);
check(await page.locator('ul.recovery').isVisible(), '還沒確認保存之前，換頁也不會關閉');
await page.evaluate(() => { location.hash = '#twostep'; });
await page.waitForTimeout(500);
await shot(page, '31-twostep-recovery');
await page.getByLabel('我已經保存恢復碼').check();
await done();
check(await page.locator('tbody tr', { hasText: '甲的手機' }).isVisible(), '列出驗證器');
check(await page.getByRole('button', { name: '移除 甲的手機' }).isDisabled(), '最後一個驗證器不能移除');
check(await page.getByText('還有 10 組可以使用').isVisible(), '恢復碼數量');
check(!(await page.content()).includes(secret) && !(await page.content()).includes(codes[0]), '離開後不再顯示密鑰與恢復碼');
await shot(page, '32-twostep-on');

console.log('登入的第二步');
const { page: second } = await open({ viewport: { width: 390, height: 844 } });
await second.goto(`${BASE}/admin`);
check(!(await second.getByLabel('驗證碼或恢復碼').isVisible()), '一開始不顯示驗證碼欄位');
await second.getByLabel('配對碼').fill(loginCodes[0]);
await second.getByRole('button', { name: '登入' }).click();
await second.waitForSelector('#login-totp:visible');
check(await second.evaluate(() => document.activeElement.id === 'login-totp'), '需要驗證碼時顯示欄位並移到那裡');
await shot(second, '33-twostep-login');
await second.getByLabel('驗證碼或恢復碼').fill('000000');
await second.keyboard.press('Enter');
await second.waitForSelector('text=驗證碼錯誤或已經用過');
check(true, '錯誤時留在登入畫面，配對碼仍可使用');
await second.getByLabel('驗證碼或恢復碼').fill(codes[0].toLowerCase());
await second.keyboard.press('Enter');
await second.waitForSelector('nav.side, .topbar, #panel');
await second.waitForSelector('#panel section.card');
check(true, '以恢復碼登入成功');

console.log('敏感操作');
// 這個瀏覽器剛驗證過：直接匯出；把驗證時間改到 15 分鐘前（模擬時間過去）需要主機，改用沒有驗證過的登入
await second.goto(`${BASE}/admin#sessions`);
const { page: old } = await open();
await old.route('**/api/v1/admin/pairing-codes', async (route) => {
  // 第一次模擬主機要求重新驗證，通過後照常送出
  if (route.request().method() === 'POST' && !old.asked) {
    old.asked = true;
    await route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: { code: 'reauth_required', message: '這個操作需要重新驗證' } }) });
  } else await route.continue();
});
await old.goto(`${BASE}/admin`);
await old.getByLabel('配對碼').fill(loginCodes[1]);
await old.getByRole('button', { name: '登入' }).click();
await old.waitForSelector('#login-totp:visible');
await old.getByLabel('驗證碼或恢復碼').fill(codes[1]);
await old.keyboard.press('Enter');
await old.waitForSelector('#panel section.card');
await go(old, '#codes');
await old.getByLabel('角色').selectOption('admin');
await old.getByRole('button', { name: /建立配對碼|產生配對碼|建立/ }).first().click();
await old.waitForSelector('dialog >> text=請再驗證一次');
await shot(old, '34-twostep-reauth');
await old.getByLabel('驗證碼或恢復碼').fill(await next());
await old.keyboard.press('Enter');
await old.waitForSelector('.newcode .code');
check(true, '重新驗證後自動完成原本的操作');

console.log('管理與停用');
await go(page, '#twostep');
await page.getByRole('button', { name: '重新產生恢復碼' }).click();
await page.getByLabel('驗證碼或恢復碼').fill(codes[2]);
await page.getByRole('button', { name: '重新產生', exact: true }).click();
await page.waitForSelector('ul.recovery');
const fresh = await page.locator('ul.recovery li').allTextContents();
check(fresh.length === 10 && !fresh.includes(codes[3]), '重新產生恢復碼');
await page.getByLabel('我已經保存恢復碼').check();
await done();
await page.getByRole('button', { name: '停用兩步驟驗證' }).click();
await page.getByRole('button', { name: '取消' }).click();
check(await page.getByText('已啟用').isVisible(), '取消時不停用');
await page.getByRole('button', { name: '停用兩步驟驗證' }).click();
await page.getByLabel('驗證碼或恢復碼').fill(codes[3]);
await page.getByRole('button', { name: '停用', exact: true }).click();
await page.waitForSelector('text=恢復碼錯誤或已經用過');
check(true, '舊的恢復碼失效');
await page.getByLabel('驗證碼或恢復碼').fill(fresh[0]);
await page.getByRole('button', { name: '停用', exact: true }).click();
await page.waitForSelector('text=未啟用');
check(true, '停用');
await go(page, '#audit');
const log = await page.locator('#panel').textContent();
check(['啟用兩步驟驗證', '停用兩步驟驗證', '重新產生恢復碼'].every((t) => log.includes(t)), '稽核紀錄以中文顯示');
await finish();

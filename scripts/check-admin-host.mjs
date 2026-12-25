// 主機管理（1.3.0）的瀏覽器實測：主機健康、裝置活動。由 scripts/check-ui.sh 執行；只對本機新建、空的主機執行。
import { nowApple, start, uuid } from './lib/ui.mjs';

const { BASE, check, open, go, setup, webApi, pairApp, event, shot, finish } = await start('check-admin-host');
const { page } = await open();
await setup(page);

console.log('主機健康');
await go(page, '#health');
check(await page.getByText('沒有 App 是管理員').isVisible(), '只有瀏覽器是管理員時提醒');
check(await page.locator('nav.side a[aria-current="page"]').textContent().then((t) => t.startsWith('主機設定')), '側欄標示「主機設定」');
const app = await pairApp(page, 'admin', '管理員的手機', 'ios', 'app/8.2.0+21; ios/19.1');
const old = await pairApp(page, 'driver', '舊版手機', 'android');
const t = nowApple();
const vehicle = { entityUUID: uuid(), plateNumber: 'UI-0001', vehicleType: 'car', fuelType: 'gas', brand: 'Toyota', modelYear: 2022, vin: '', custodian: '', isElectric: false, lastModifiedAt: t - 10 };
await app('POST', 'events', { events: [event('vehicle', vehicle), { ...event('vehicle', { ...vehicle, lastModifiedAt: t }, 'update'), expectedRevision: 9 }] });
await app('GET', 'changes?since=0');
await old('GET', 'changes?since=0');
await go(page, '#health');
check(!(await page.getByText('沒有 App 是管理員').isVisible()), '有 App 管理員後不再提醒');
check(await page.getByText('過去 24 小時的版本衝突').isVisible(), '列出版本衝突');
check((await page.locator('tr', { hasText: '車輛' }).first().textContent()).includes('1'), '資料量：車輛 1 筆');
check(await page.getByText(/SQLite 3\./).isVisible(), '顯示資料庫版本');
await shot(page, '20-health');

console.log('裝置活動');
await go(page, '#devices');
const row = (name) => page.locator('tbody tr', { hasText: name });
check((await row('管理員的手機').textContent()).includes('8.2.0+21') && (await row('管理員的手機').textContent()).includes('iOS 19.1'), '顯示 App 版本與系統');
check((await row('管理員的手機').textContent()).includes('完整支援'), '顯示相容性');
check((await row('管理員的手機').textContent()).includes('同步') && (await row('管理員的手機').textContent()).includes('寫入'), '顯示同步與寫入時間');
check((await row('舊版手機').textContent()).includes('未知版本'), '沒有回報版本時明確顯示「未知版本」');
await shot(page, '21-devices');

console.log('網頁登入');
const other = await open();
const { code } = await webApi(page, 'POST', 'admin/pairing-codes', { role: 'admin' });
await other.page.goto(`${BASE}/admin`);
await other.page.getByLabel('配對碼').fill(code);
await other.page.getByLabel('這個瀏覽器的名稱').fill('公用電腦');
await other.page.getByRole('button', { name: '登入', exact: true }).click();
await other.page.waitForSelector('nav.side');
await go(page, '#sessions');
check(await page.locator('tbody tr').count() === 2 && (await row('公用電腦').textContent()).includes('不記住瀏覽器'), '列出兩個網頁登入，不含 App');
await shot(page, '22-sessions');
await page.getByRole('button', { name: '撤銷 公用電腦 的登入' }).click();
await page.waitForFunction(() => document.querySelectorAll('tbody tr').length === 1);
check(await page.getByRole('button', { name: '撤銷其他全部登入' }).isDisabled(), '沒有其他登入時不能按「撤銷其他全部登入」');
await other.page.goto(`${BASE}/admin#devices`);
await other.page.reload();
check(await other.page.getByLabel('配對碼').isVisible().catch(() => false) || await other.page.waitForSelector('#login-code').then(() => true, () => false), '被撤銷的瀏覽器回到登入頁');

console.log('稽核紀錄');
await other.page.getByLabel('配對碼').fill('WRNG-CODE');
await other.page.getByRole('button', { name: '登入', exact: true }).click();
await other.page.waitForSelector('.banner.error');
await go(page, '#audit');
check(await page.locator('tbody tr', { hasText: '失敗' }).first().textContent().then((x) => x.includes('登入網頁管理') && x.includes('配對碼或設定碼錯誤')), '失敗的登入有標示與原因');
await page.getByLabel('結果').selectOption('failed');
await page.getByRole('button', { name: '套用' }).click();
await page.waitForFunction(() => location.hash.includes('outcome=failed') && document.querySelectorAll('tbody tr').length === 1);
check(true, '篩選「失敗」只剩一筆');
await shot(page, '23-audit');
const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '匯出 CSV' }).click()]);
check(/^FleetDispatch_audit_\d{4}-\d{2}-\d{2}\.csv$/.test(file.suggestedFilename()), `匯出 ${file.suggestedFilename()}`);
await page.getByRole('button', { name: '清除' }).click();
await page.waitForFunction(() => location.hash === '#audit' && document.querySelectorAll('tbody tr').length > 5);
check(await page.locator('tbody tr', { hasText: '匯出稽核紀錄' }).count() === 1, '匯出本身也留下紀錄');

console.log('換頁');
await page.route('**/admin/health', async (route) => { await new Promise((r) => setTimeout(r, 1200)); await route.continue().catch(() => {}); });
await page.evaluate(() => { location.hash = '#health'; });
await page.waitForTimeout(200);
await page.evaluate(() => { location.hash = '#sessions'; });
await page.waitForTimeout(1800);
check(await page.locator('#panel').textContent().then((x) => x.includes('網頁登入') && !x.includes('這台主機的版本、資料量')), '較慢的上一個畫面不會蓋掉現在的畫面');
await go(page, '#audit?action=data%3Acreate');
check(await page.locator('tbody tr').count().then((n) => n > 0) && !(await page.locator('tbody').textContent()).includes('建立配對碼'), '篩選「新增資料」不含管理操作');

await finish();

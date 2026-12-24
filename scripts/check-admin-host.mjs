// 主機管理（1.3.0）的瀏覽器實測：主機健康、裝置活動。由 scripts/check-ui.sh 執行；只對本機新建、空的主機執行。
import { nowApple, start, uuid } from './lib/ui.mjs';

const { check, open, go, setup, pairApp, event, shot, finish } = await start('check-admin-host');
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

await finish();

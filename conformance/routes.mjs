// API 路由與角色的清單（說明：docs/authorization.md）。新增端點時，三種實作的路由表、文件與這裡必須一起改，
// 否則 routes.test.mjs 失敗；authorization-suite.mjs 依這份清單對每一個端點執行負向授權測試。
//
// access：public 不需要登入；any 任何已配對的裝置（內容依角色與資料範圍過濾）；writer 管理員與駕駛；admin 只有管理員。

export const ROUTES = [
  ['info', { GET: 'public' }],
  ['pair', { POST: 'public' }],
  ['web/login', { POST: 'public' }],
  ['web/upgrade', { POST: 'public' }],
  ['session', { GET: 'any' }],
  ['unpair', { POST: 'any' }],
  ['snapshot', { GET: 'any' }],
  ['changes', { GET: 'any' }],
  ['events', { POST: 'any' }],
  ['locations', { GET: 'any', POST: 'writer' }],
  ['admin/devices', { GET: 'admin' }],
  ['admin/devices/*', { PATCH: 'admin', DELETE: 'admin' }],
  ['admin/pairing-codes', { GET: 'admin', POST: 'admin' }],
  ['admin/pairing-codes/*', { DELETE: 'admin' }],
  ['admin/server', { PATCH: 'admin' }],
  ['admin/audit', { GET: 'admin' }],
  ['admin/history', { GET: 'admin' }],
  ['admin/schema', { GET: 'admin' }],
  ['admin/records', { GET: 'admin' }],
  ['admin/records/*/*', { GET: 'admin', PATCH: 'admin' }],
  ['admin/records/*/*/impact', { GET: 'admin' }],
  ['admin/records/*/*/delete', { POST: 'admin' }],
  ['admin/requests/*/approve', { POST: 'admin' }],
  ['admin/requests/*/reject', { POST: 'admin' }],
  ['admin/reports/summary', { GET: 'admin' }],
  ['admin/reports/export', { GET: 'admin' }],
  ['admin/health', { GET: 'admin' }],
  ['admin/web-sessions', { GET: 'admin' }],
  ['admin/web-sessions/revoke-others', { POST: 'admin' }],
  ['admin/web-sessions/*', { DELETE: 'admin' }],
  ['admin/audit/export', { GET: 'admin' }],
];

// HTTP 處理：路由、驗證、各端點（規格：docs/protocol.md）。只用 Web 標準的 Request／Response，
// Cloudflare Workers 直接使用；Docker 版由 node:http 轉接。

import { auditSummary, changedFields, historyJson } from './admin.ts';
import { AdminApi } from './admin-api.ts';
import { CLIENT_HEADER, compatibility, parseClient } from './client-info.ts';
import type { ClientInfo } from './client-info.ts';
import { constantTimeEqual, newPairingCode, newToken, normalizePairingCode, sha256Hex } from './crypto.ts';
import type { DeviceRow, SqlDb } from './db.ts';
import { Repo } from './db.ts';
import { auditCsv, auditFilter, auditJson, health, revokeWebSession, webSessions } from './host-admin.ts';
import { authorize, outgoingPayload, parseBinding, scopeFields, validateEvent, visible } from './rules.ts';
import type { DriverBinding, Entity, EventResult, Role, ServerConfig, Session, StoredRecord, SyncEvent } from './types.ts';
import { ApiError, ENTITIES, ROLES, SNAPSHOT_KEYS, VEHICLE_CHILDREN } from './types.ts';
import {
  MAX_JSON_NESTING, badRequest, cleanName, intParam, isObject, msToApple, normalizeUuid, nowMs, num, rateLimitKey, str, withinJsonNesting,
} from './util.ts';
import {
  MAX_AUTHENTICATORS, MAX_TOTP_FAILURES, newRecoveryCode, newTotpSecret, normalizeTotp, REAUTH_MS, RECOVERY_CODES, TOTP_PENDING_MS, totpStep, totpUri,
} from './totp.ts';
import { SERVER_VERSION } from './version.ts';
import { acceptsHtml, adminResponse, homeResponse, httpsOnlyResponse, isHome, matchAdmin } from './web.ts';
import {
  CSRF_HEADER, WEB_SESSION_LIFETIME, WEB_TOUCH_INTERVAL_MS, clearSessionCookie, crossSite, csrfToken, isJsonContent, isSecureRequest,
  readSessionCookie, sessionCookie, webExpiry, webSessionKind,
} from './web-session.ts';
import type { WebSessionKind } from './web-session.ts';

export const LIMITS = { maxEventsPerRequest: 500, maxBodyBytes: 5 * 1024 * 1024, maxPayloadBytes: 1024 * 1024 };
const TOTP_REQUIRED = '這台主機已啟用兩步驟驗證，請輸入驗證器 App 的 6 位數驗證碼或恢復碼';
const TOKEN_TTL_MS = 90 * 24 * 3600 * 1000;
const TOUCH_INTERVAL_MS = 3600 * 1000;
/** 最近同步時間最多每 5 分鐘寫入一次（1.3.0）。 */
const ACTIVITY_INTERVAL_MS = 5 * 60 * 1000;
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;
/** 登入與配對失敗的稽核紀錄每小時最多幾筆（所有來源合計）。 */
const MAX_FAILED_AUDIT = 20;
const MISSING_FACTOR = { reason: 'totp_required' };
/** 被拒絕的請求的稽核紀錄每台裝置每小時最多幾筆。 */
const MAX_DENIED_AUDIT = 20;
/** 驗證碼的嘗試次數在 fd_attempts 的鍵（不是 IP，不會與來源混淆）。 */
const TOTP_KEY = 'totp:';

/** 通過的第二步：驗證碼或恢復碼。 */
type Factor = 'totp' | 'recovery';
const LOCATION_STALE_MS = 300 * 1000;
const LOCATION_TTL_MS = 30 * 60 * 1000;

export interface RequestContext {
  db: SqlDb;
  config: ServerConfig;
  /** 來源 IP（嘗試次數限制用）；無法取得時給空字串。 */
  clientIp: string;
}

const initialized = new WeakMap<SqlDb, Promise<void>>();
const lastPurge = new WeakMap<SqlDb, number>();
/** 已處理事件的保留期間。 */
const PROCESSED_TTL_MS = 30 * 24 * 3600 * 1000;

type ValidEvent = Extract<ReturnType<typeof validateEvent>, { ok: true }>;

/** 事件的 `expectedRevision`（1.2.0，選填）：沒有時 null；不是非負整數時 undefined（拒絕）。 */
function optionalRevision(raw: unknown): number | null | undefined {
  if (!isObject(raw) || raw.expectedRevision === undefined || raw.expectedRevision === null) return null;
  const n = raw.expectedRevision;
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : undefined;
}

/** 每個資料庫連線（Worker isolate、Node 程序）只建立一次資料表（CREATE TABLE IF NOT EXISTS）。 */
function ensureInit(repo: Repo, config: ServerConfig): Promise<void> {
  let p = initialized.get(repo.db);
  if (!p) {
    p = repo.init(config.defaultName, nowMs());
    initialized.set(repo.db, p);
    p.catch(() => initialized.delete(repo.db));
  }
  return p;
}

/**
 * 誰可以使用：`public` 不需要登入（自己檢查配對碼或舊權杖）、`any` 任何已配對的裝置（內容依角色與範圍過濾）、
 * `writer` 管理員與駕駛、`admin` 只有管理員（完整說明：docs/authorization.md）。
 */
type Access = 'public' | 'any' | 'writer' | 'admin';

/**
 * 各路徑允許的方法與角色（`*` 是一段任意值）。角色在進入端點之前統一檢查；沒有列在這裡的路徑一律 404、
 * 沒有列出的方法一律 405，所以新增端點時不可能忘記決定誰能使用。
 */
const ROUTES: [string, Partial<Record<string, Access>>][] = [
  ['info', { GET: 'public' }],
  ['pair', { POST: 'public' }],
  // 1.2.0：網頁管理以 HttpOnly Cookie 登入（docs/protocol.md §13.1）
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
  // 1.2.0：網頁管理的資料查詢與受控修改（docs/protocol.md §7.2–7.6）
  ['admin/schema', { GET: 'admin' }],
  ['admin/records', { GET: 'admin' }],
  ['admin/records/*/*', { GET: 'admin', PATCH: 'admin' }],
  ['admin/records/*/*/impact', { GET: 'admin' }],
  ['admin/records/*/*/delete', { POST: 'admin' }],
  ['admin/requests/*/approve', { POST: 'admin' }],
  ['admin/requests/*/reject', { POST: 'admin' }],
  // 1.2.0：報表（docs/reports.md）
  ['admin/reports/summary', { GET: 'admin' }],
  ['admin/reports/export', { GET: 'admin' }],
  // 1.3.0：主機健康（docs/protocol.md §7.9）
  ['admin/health', { GET: 'admin' }],
  // 1.3.0：網頁工作階段（§7.10）、稽核紀錄的匯出（§7.11）
  ['admin/web-sessions', { GET: 'admin' }],
  ['admin/web-sessions/revoke-others', { POST: 'admin' }],
  ['admin/web-sessions/*', { DELETE: 'admin' }],
  ['admin/audit/export', { GET: 'admin' }],
  // 1.3.0：管理員的兩步驟驗證（§7.12）
  ['admin/totp', { GET: 'admin' }],
  ['admin/totp/verify', { POST: 'admin' }],
  ['admin/totp/authenticators', { POST: 'admin' }],
  ['admin/totp/authenticators/*/confirm', { POST: 'admin' }],
  ['admin/totp/authenticators/*/remove', { POST: 'admin' }],
  ['admin/totp/recovery-codes', { POST: 'admin' }],
  ['admin/totp/disable', { POST: 'admin' }],
];

function matchRoute(seg: string[]): [string, Partial<Record<string, Access>>] | null {
  for (const [pattern, methods] of ROUTES) {
    const parts = pattern.split('/');
    if (parts.length === seg.length && parts.every((p, i) => p === '*' || p === seg[i])) return [pattern, methods];
  }
  return null;
}

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extra,
    },
  });
}

/** CSV 下載（報表匯出）：檔名同時給 ASCII 版本與 RFC 5987 的 UTF-8 版本。 */
function csvResponse(r: { filename: string; body: string }): Response {
  const ascii = r.filename.replace(/[^A-Za-z0-9._-]/g, '_');
  return new Response(r.body, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      // RFC 3986 的嚴格編碼（與 PHP 的 rawurlencode 相同）
      'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(r.filename).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

const noContent = (extra: Record<string, string> = {}): Response =>
  new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra } });

function errorResponse(e: ApiError): Response {
  const extra: Record<string, string> = {};
  if (e.retryAfter !== undefined) extra['Retry-After'] = String(e.retryAfter);
  return json({ error: { code: e.code, message: e.message, ...(e.details ?? {}) } }, e.status, extra);
}

/** 取 `/api/v1/` 之後的路徑（支援基底路徑與 `/index.php/api/v1/`）。 */
export function apiPath(pathname: string): string | null {
  const i = pathname.indexOf('/api/v1/');
  if (i >= 0) return pathname.slice(i + '/api/v1/'.length).replace(/\/+$/, '');
  if (pathname.endsWith('/api/v1')) return '';
  return null;
}

/** 請求的本體；超過上限時是 null（驗證權杖之後才回報）。 */
async function readBody(request: Request): Promise<string | null> {
  if (Number(request.headers.get('Content-Length') ?? '0') > LIMITS.maxBodyBytes) return null;
  const text = await request.text();
  return new TextEncoder().encode(text).length > LIMITS.maxBodyBytes ? null : text;
}

function parseBody(text: string | null): Record<string, unknown> {
  if (text === null) throw new ApiError(413, 'payload_too_large', '請求本體超過 5 MB');
  // 巢狀層數與 PHP 版相同（docs/security-review.md §4.7）
  if (!withinJsonNesting(text, MAX_JSON_NESTING)) throw badRequest('請求本體不是合法的 JSON');
  try {
    const v: unknown = JSON.parse(text);
    if (!isObject(v)) throw badRequest('請求本體必須是 JSON 物件');
    return v;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw badRequest('請求本體不是合法的 JSON');
  }
}

function bindingOf(row: { driver_uuid: string | null; driver_name: string | null }): DriverBinding | null {
  return row.driver_uuid ? { driverUuid: row.driver_uuid, driverName: row.driver_name ?? '' } : null;
}

/** 撤銷時一併刪除的配對碼數量（稽核摘要；沒有時不寫）。 */
const codesNote = (codes: number): { codes?: number } => (codes > 0 ? { codes } : {});

/** 登入用的第二步（稽核摘要；沒有要求時不寫）。 */
const factorNote = (factor: Factor | null): { factor?: Factor } => (factor ? { factor } : {});
const mfaAtOf = (d: DeviceRow): number | null => (d.mfa_at === null || d.mfa_at === undefined ? null : Number(d.mfa_at));

const activityOf = (d: DeviceRow): { client: ClientInfo | null; lastSyncAt: number | null } => ({
  client: d.client_version === null ? null : { version: d.client_version, os: d.client_os },
  lastSyncAt: d.last_sync_at === null ? null : Number(d.last_sync_at),
});

function deviceJson(d: DeviceRow) {
  return {
    deviceId: d.device_id,
    name: d.name,
    platform: d.platform,
    role: d.role,
    driverBinding: bindingOf(d),
    pairedAt: Number(d.paired_at),
    lastSeenAt: d.last_seen_at === null ? null : Number(d.last_seen_at),
    tokenExpiresAt: d.token_expires_at === null || d.revoked_at !== null ? null : Number(d.token_expires_at),
    revokedAt: d.revoked_at === null ? null : Number(d.revoked_at),
    // 1.2.0：網頁管理的登入（`session` 不記住、`remember` 記住；App 與 1.1 的網頁權杖是 null）與登入期限
    webSession: webSessionKind(d.web_session),
    sessionUntil: webSessionKind(d.web_session) === null || d.session_until === null ? null : Number(d.session_until),
    // 1.3.0：裝置活動。App 版本由用戶端回報（X-FleetDispatch-Client）；沒有回報時是 null，compatibility 是 unknown
    client: d.client_version === null ? null : { version: d.client_version, os: d.client_os },
    compatibility: compatibility(d.platform, d.client_version),
    lastSyncAt: d.last_sync_at === null ? null : Number(d.last_sync_at),
    lastWriteAt: d.last_write_at === null ? null : Number(d.last_write_at),
  };
}

/** 網頁登入與轉換（沒有登入 Cookie 的請求）：自訂標頭、同一個來源、JSON 本體。 */
function requireWebRequest(request: Request): void {
  if ((request.headers.get(CSRF_HEADER) ?? '').trim() === '' || crossSite(request)) {
    throw new ApiError(403, 'csrf_failed', '請求來源驗證失敗，請重新整理網頁後再試');
  }
  if (!isJsonContent(request)) throw new ApiError(415, 'unsupported_media_type', '請求本體必須是 JSON（Content-Type: application/json）');
}

export class Api {
  repo: Repo;
  config: ServerConfig;
  ip: string;

  constructor(ctx: RequestContext) {
    this.repo = new Repo(ctx.db);
    this.config = ctx.config;
    // 配對嘗試次數限制的來源（IPv6 以 /64 網段計算，docs/security-review.md §4.5）
    this.ip = rateLimitKey(ctx.clientIp);
  }

  async handle(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      // 網頁（不需要資料庫）：管理頁只在設定的管理網址出現；首頁是 App 介紹，瀏覽器開啟找不到的網址也顯示首頁（404）。
      const method = request.method.toUpperCase();
      const path = apiPath(url.pathname);
      if (method === 'GET' || method === 'HEAD') {
        if (this.config.adminPath !== null) {
          const hit = matchAdmin(url.pathname, this.config.adminPath);
          if (hit && this.config.requireHttps && !isSecureRequest(request)) return httpsOnlyResponse(method);
          if (hit) return adminResponse(hit.kind, hit.base, this.config.adminPath, method);
        }
        if (path === null && isHome(url.pathname)) return homeResponse(200, method);
        if (path === null && acceptsHtml(request.headers.get('Accept'))) return homeResponse(404, method);
      }
      if (path === null) throw new ApiError(404, 'not_found', '找不到這個端點');
      await ensureInit(this.repo, this.config);
      return await this.route(request, url, path);
    } catch (e) {
      if (e instanceof ApiError) return errorResponse(e);
      // 不洩漏內部細節；部署環境自己的日誌可以看到。
      console.error('[fleetdispatch-server]', e);
      return errorResponse(new ApiError(500, 'server_error', '主機內部錯誤'));
    }
  }

  private async route(request: Request, url: URL, path: string): Promise<Response> {
    const m = request.method.toUpperCase();
    const seg = path.split('/');
    const route = matchRoute(seg);
    if (!route) throw new ApiError(404, 'not_found', '找不到這個端點');
    const access = Object.hasOwn(route[1], m) ? route[1][m] : undefined;
    if (access === undefined) throw new ApiError(405, 'method_not_allowed', '不支援這個方法');
    const is = (method: string, pattern: string) => m === method && route[0] === pattern;

    if (is('GET', 'info')) return json(await this.info());
    // 1.3.0：設定為只接受 HTTPS 時，連線資訊以外的端點都不處理（docs/deployment-security.md §1）
    if (this.config.requireHttps && !isSecureRequest(request)) throw new ApiError(403, 'https_required', '這台主機只接受 HTTPS 連線，請改用 https:// 的網址');
    // 先收完本體再驗證權杖：權限以處理當時為準，不受本體傳送多久影響
    const body = m === 'GET' || m === 'HEAD' ? '' : await readBody(request);
    if (is('POST', 'pair')) return json(await this.pair(parseBody(body)));
    if (is('POST', 'web/login')) {
      requireWebRequest(request);
      return this.webLogin(request, parseBody(body));
    }
    if (is('POST', 'web/upgrade')) {
      requireWebRequest(request);
      return this.webUpgrade(request, parseBody(body));
    }

    // 以下需要權杖（App：Authorization 標頭；網頁管理：登入 Cookie）。
    const session = await this.authenticate(request, route[0]);
    await this.trackActivity(session, request, route[0]);
    if ((access === 'admin' && session.role !== 'admin') || (access === 'writer' && session.role === 'viewer')) {
      await this.auditDenied(session, `${m} ${route[0]}`, 'role');
      throw new ApiError(403, 'forbidden', access === 'admin' ? '只有管理員可以使用' : '檢視者不能使用');
    }

    if (is('GET', 'session')) return json(await this.sessionJson(session));
    if (is('POST', 'unpair')) return this.unpairSelf(request, session);
    if (is('GET', 'snapshot')) return json(await this.snapshot(session));
    if (is('GET', 'changes')) return json(await this.changes(session, url));
    if (is('POST', 'events')) return json(await this.events(session, parseBody(body)));
    if (is('POST', 'locations')) return this.postLocation(session, parseBody(body));
    if (is('GET', 'locations')) return json(await this.locations(session));

    if (seg[0] === 'admin') {
      if (is('GET', 'admin/devices')) return json({ devices: (await this.repo.listDevices()).map(deviceJson) });
      if (is('PATCH', 'admin/devices/*')) return json(await this.patchDevice(session, seg[2], parseBody(body)));
      if (is('DELETE', 'admin/devices/*')) return this.deleteDevice(session, seg[2]);
      if (is('POST', 'admin/pairing-codes')) return json(await this.createCode(session, parseBody(body)));
      if (is('GET', 'admin/pairing-codes')) return json(await this.listCodes());
      if (is('DELETE', 'admin/pairing-codes/*')) return this.deleteCode(session, seg[2]);
      if (is('PATCH', 'admin/server')) return json(await this.rename(session, parseBody(body)));
      if (is('GET', 'admin/audit')) return json(await this.audit(url));
      if (is('GET', 'admin/history')) return json(await this.history(session, url));
      if (is('GET', 'admin/web-sessions')) return json(await webSessions(this.repo, session));
      if (is('POST', 'admin/web-sessions/revoke-others')) return json(await this.revokeOtherWebSessions(session));
      if (is('DELETE', 'admin/web-sessions/*')) {
        const { device: d, codes } = await revokeWebSession(this.repo, session, seg[2]);
        await this.auditOp(session, 'device', d.device_id, 'web-revoke', { name: d.name, role: d.role, ...codesNote(codes) });
        return noContent();
      }
      if (is('GET', 'admin/totp')) return json(await this.totpStatus(session));
      if (is('POST', 'admin/totp/verify')) return json(await this.totpVerify(session, parseBody(body)));
      if (is('POST', 'admin/totp/authenticators')) return json(await this.totpEnroll(session, parseBody(body)));
      if (is('POST', 'admin/totp/authenticators/*/confirm')) return json(await this.totpConfirm(session, seg[3], parseBody(body)));
      if (is('POST', 'admin/totp/authenticators/*/remove')) return json(await this.totpRemove(session, seg[3], parseBody(body)));
      if (is('POST', 'admin/totp/recovery-codes')) return json(await this.totpRecoveryCodes(session, parseBody(body)));
      if (is('POST', 'admin/totp/disable')) return json(await this.totpDisable(session, parseBody(body)));
      if (is('GET', 'admin/audit/export')) return this.exportAudit(session, url);
      if (is('GET', 'admin/health')) return json(await health(this.repo, this.config, request));
      const admin = new AdminApi(this.repo, session);
      if (is('GET', 'admin/schema')) return json(admin.schema());
      if (is('GET', 'admin/records')) return json(await admin.list(url));
      if (is('GET', 'admin/records/*/*')) return json(await admin.detail(seg[2], seg[3]));
      if (is('PATCH', 'admin/records/*/*')) return json(await admin.edit(seg[2], seg[3], parseBody(body)));
      if (is('GET', 'admin/records/*/*/impact')) return json(await admin.impact(seg[2], seg[3]));
      if (is('POST', 'admin/records/*/*/delete')) return json(await admin.remove(seg[2], seg[3], parseBody(body)));
      if (is('POST', 'admin/requests/*/approve')) return json(await admin.decide(seg[2], 'approve', parseBody(body)));
      if (is('POST', 'admin/requests/*/reject')) return json(await admin.decide(seg[2], 'reject', parseBody(body)));
      if (is('GET', 'admin/reports/summary')) return json(await admin.reportSummary(url));
      if (is('GET', 'admin/reports/export')) {
        await this.requireRecent(session);
        const report = await admin.reportExport(url);
        await this.auditOp(session, 'report', '', 'export', { kind: url.searchParams.get('kind'), from: url.searchParams.get('from'), to: url.searchParams.get('to') });
        return csvResponse(report);
      }
    }
    throw new ApiError(404, 'not_found', '找不到這個端點');
  }

  // ───────── 公開端點 ─────────

  async info() {
    const meta = await this.repo.meta();
    return {
      product: 'FleetDispatch Server',
      apiVersion: 1,
      serverVersion: SERVER_VERSION,
      variant: this.config.variant,
      serverId: meta.serverId,
      name: meta.name,
      time: nowMs(),
      setupRequired: (await this.repo.countActiveAdmins(nowMs())) === 0,
      setupConfigured: this.config.setupToken !== null,
      // 1.2.0：idempotency（重送同一個事件回傳第一次的結果）、revision（每筆資料的版本、expectedRevision 與 conflict）、
      // history（修改前後歷史）、webSession（網頁管理以 Cookie 登入）。
      // 1.3.0：clientInfo（X-FleetDispatch-Client 回報 App 版本）、health（主機健康）、webSessions（網頁工作階段）、
      // auditFilter（稽核紀錄的篩選、結果與匯出）、totp（管理員的兩步驟驗證）。舊版 App 不使用這些能力，照舊運作。
      features: ['liveLocations', 'audit', 'idempotency', 'revision', 'history', 'webSession', 'clientInfo', 'health', 'webSessions', 'auditFilter', 'totp'],
      schemaVersion: await this.repo.schemaVersion(),
      limits: { maxEventsPerRequest: LIMITS.maxEventsPerRequest, maxBodyBytes: LIMITS.maxBodyBytes },
    };
  }

  private async serverJson() {
    const meta = await this.repo.meta();
    return { id: meta.serverId, name: meta.name, time: nowMs() };
  }

  async pair(body: Record<string, unknown>) {
    const code = str(body.code);
    const deviceId = normalizeUuid(body.deviceId);
    const deviceName = cleanName(body.deviceName, 100);
    const platform = typeof body.platform === 'string' ? body.platform.trim().slice(0, 20) : '';
    if (!code || !deviceId || !deviceName) throw badRequest('需要 code、deviceId（UUID）與 deviceName');

    const now = nowMs();
    const grant = await this.audited('pair', deviceName, () => this.checkCode(code, now));
    const existing = await this.repo.deviceById(deviceId);
    if (existing && existing.revoked_at === null && existing.token_hash !== null && Number(existing.token_expires_at ?? 0) > now) {
      throw new ApiError(409, 'device_conflict', '這台裝置已經配對；請由管理員先解除配對');
    }
    const factor = grant.role === 'admin' ? await this.secondFactor(body, now, 'pair', { deviceId: '', deviceName }) : null;

    const token = newToken();
    const expiresAt = now + TOKEN_TTL_MS;
    const ok = await this.repo.pairDevice(
      { id: deviceId, name: deviceName, platform, role: grant.role, binding: grant.binding, tokenHash: await sha256Hex(token), expiresAt, mfaAt: factor ? now : null },
      now,
      grant.codeHash,
    );
    if (!ok) return this.failCode(now);
    await this.auditOp({ deviceId, deviceName }, 'device', deviceId, 'pair', {
      role: grant.role, platform, via: grant.codeHash ? 'code' : 'setup', codeId: grant.codeId, driverBinding: grant.binding, ...factorNote(factor),
    });
    return { token, deviceId, role: grant.role, driverBinding: grant.binding, server: await this.serverJson(), tokenExpiresAt: expiresAt };
  }

  /**
   * 管理操作的稽核紀錄（1.2.0，docs/audit-history.md §3）：配對、網頁登入、解除配對、裝置的角色與綁定、配對碼、主機名稱。
   * 摘要是 JSON，不含權杖、配對碼本身與駕駛人的個資。
   */
  private async auditOp(
    actor: { deviceId: string; deviceName: string }, entity: 'device' | 'pairingCode' | 'server' | 'audit' | 'report' | 'totp', entityId: string, operation: string,
    summary: Record<string, unknown> | null, outcome: 'ok' | 'failed' = 'ok',
  ): Promise<void> {
    await this.repo.addAudit({
      at: nowMs(), device_id: actor.deviceId, device_name: actor.deviceName, entity, entity_id: entityId, operation,
      summary: summary === null ? '' : JSON.stringify(summary), outcome,
    });
  }

  /**
   * 登入與配對失敗的稽核（1.3.0）：記下原因，不記輸入的內容與來源 IP。任何人都能送出錯誤的配對碼，
   * 所以所有來源合計每小時最多記 [MAX_FAILED_AUDIT] 筆（總次數仍可在主機健康看到）。
   */
  private async auditFailure(operation: 'pair' | 'web-login', deviceName: string, reason: string): Promise<void> {
    if ((await this.repo.failuresSince(nowMs() - 3600 * 1000)) > MAX_FAILED_AUDIT) return;
    await this.auditOp({ deviceId: '', deviceName }, 'device', '', operation, { reason }, 'failed');
  }

  /**
   * 被拒絕的請求的稽核（1.3.0）：已配對的裝置使用角色不允許的端點（role）、回報範圍外的車趟（scope）、網頁的來源驗證失敗（csrf）。
   * 只記端點的樣式與原因，不記請求的內容；每台裝置每小時最多記 [MAX_DENIED_AUDIT] 筆。逐筆事件的拒絕在修改前後歷史。
   */
  private async auditDenied(actor: { deviceId: string; deviceName: string }, route: string, reason: 'role' | 'scope' | 'csrf'): Promise<void> {
    if ((await this.repo.countAudit('denied', nowMs() - 3600 * 1000, actor.deviceId)) >= MAX_DENIED_AUDIT) return;
    await this.auditOp(actor, 'device', actor.deviceId, 'denied', { route, reason }, 'failed');
  }

  /** 執行配對碼的檢查；失敗時留下稽核紀錄再回報原本的錯誤。 */
  private async audited<T>(operation: 'pair' | 'web-login', deviceName: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'invalid_code') await this.auditFailure(operation, deviceName, e.code);
      throw e;
    }
  }

  private async revokeOtherWebSessions(s: Session) {
    const { revoked, codes } = await this.repo.revokeOtherWebSessions(s.deviceId, nowMs());
    if (revoked > 0) await this.auditOp(s, 'device', s.deviceId, 'web-revoke-all', { count: revoked, ...codesNote(codes) });
    return { revoked, codes };
  }

  private async exportAudit(s: Session, url: URL): Promise<Response> {
    await this.requireRecent(s);
    const { filename, body, count, filter } = await auditCsv(this.repo, url);
    await this.auditOp(s, 'audit', '', 'export', { count, filter });
    return csvResponse({ filename, body });
  }

  /** 最後一位管理員的保護擋下的操作也留下紀錄（1.3.0）。 */
  private async refuseLastAdmin(s: Session, deviceId: string, operation: string, message: string): Promise<never> {
    await this.auditOp(s, 'device', deviceId, operation, { reason: 'last_admin' }, 'failed');
    throw new ApiError(409, 'last_admin', message);
  }

  /**
   * 檢查配對碼或設定碼（配對與網頁登入共用）：嘗試次數限制、沒有可以使用的管理員時比對設定碼、否則找可以使用的配對碼。
   * 錯誤時記一次失敗並回 401（還沒有用掉配對碼）。
   */
  private async checkCode(
    code: string, now: number,
  ): Promise<{ role: Role; binding: DriverBinding | null; codeHash: string | null; codeId: string | null }> {
    await this.checkFailureLimit(now);
    if ((await this.repo.countActiveAdmins(now)) === 0) {
      if (this.config.setupToken === null) throw new ApiError(409, 'setup_not_configured', '主機尚未設定設定碼（請依部署文件設定 FD_SETUP_TOKEN）');
      if (!constantTimeEqual(code.trim(), this.config.setupToken)) return this.failCode(now);
      return { role: 'admin', binding: null, codeHash: null, codeId: null };
    }
    const codeHash = await sha256Hex(normalizePairingCode(code));
    const row = await this.repo.findUsableCode(codeHash, now);
    if (!row) return this.failCode(now);
    return { role: row.role, binding: row.role === 'driver' ? bindingOf(row) : null, codeHash, codeId: row.id };
  }

  /** 同一個來源 15 分鐘內失敗太多次時回 429。 */
  private async checkFailureLimit(now: number): Promise<void> {
    const f = await this.repo.failures(this.ip, now - ATTEMPT_WINDOW_MS);
    if (f.count >= MAX_FAILURES) this.tooMany(f.oldest, now);
  }

  private tooMany(oldest: number | null, now: number): never {
    const retry = Math.max(1, Math.ceil(((oldest ?? now) + ATTEMPT_WINDOW_MS - now) / 1000));
    throw new ApiError(429, 'rate_limited', '嘗試太多次，請稍後再試', retry);
  }

  private async failCode(now: number): Promise<never> {
    await this.repo.recordFailure(this.ip, now);
    throw new ApiError(401, 'invalid_code', '配對碼錯誤、已使用或已過期');
  }

  // ───────── 網頁管理的登入（1.2.0） ─────────

  /**
   * 網頁管理登入：以管理員的配對碼（或沒有可以使用的管理員時的設定碼）建立一個網頁裝置，權杖只放在 HttpOnly Cookie。
   * 不是管理員的配對碼回 403 admin_only，配對碼不會被用掉。
   */
  private async webLogin(request: Request, body: Record<string, unknown>): Promise<Response> {
    const code = str(body.code);
    const deviceName = cleanName(body.deviceName, 100);
    if (!code || !deviceName) throw badRequest('需要 code 與 deviceName');
    if (body.remember !== undefined && typeof body.remember !== 'boolean') throw badRequest('remember 必須是 true 或 false');
    const kind: WebSessionKind = body.remember === true ? 'remember' : 'session';

    const now = nowMs();
    const grant = await this.audited('web-login', deviceName, () => this.checkCode(code, now));
    if (grant.role !== 'admin') throw new ApiError(403, 'admin_only', '網頁管理只能用「管理員」的配對碼登入');
    const factor = await this.secondFactor(body, now, 'web-login', { deviceId: '', deviceName });
    const deviceId = crypto.randomUUID().toUpperCase();
    const token = newToken();
    const until = now + WEB_SESSION_LIFETIME[kind].maxMs;
    const expiresAt = webExpiry(kind, now, until);
    const ok = await this.repo.pairDevice(
      { id: deviceId, name: deviceName, platform: 'web', role: 'admin', binding: null, tokenHash: await sha256Hex(token), expiresAt, web: { kind, until }, mfaAt: factor ? now : null },
      now,
      grant.codeHash,
    );
    if (!ok) return this.failCode(now);
    await this.auditOp({ deviceId, deviceName }, 'device', deviceId, 'web-login', {
      via: grant.codeHash ? 'code' : 'setup', codeId: grant.codeId, remember: kind === 'remember', ...factorNote(factor),
    });
    return this.webSessionResponse(request, token, deviceId, kind, until, now);
  }

  /**
   * 1.1 的網頁登入（瀏覽器保存的權杖，以 Authorization 標頭送來）換成 Cookie：同一台網頁裝置換新權杖，舊權杖立即失效。
   * 只接受網頁（platform 是 web）且還沒有轉換的權杖；App 的權杖回 403 not_web_session。
   */
  private async webUpgrade(request: Request, body: Record<string, unknown>): Promise<Response> {
    if (body.remember !== undefined && typeof body.remember !== 'boolean') throw badRequest('remember 必須是 true 或 false');
    const kind: WebSessionKind = body.remember === true ? 'remember' : 'session';
    const match = /^Bearer\s+([A-Za-z0-9_-]{20,200})$/.exec((request.headers.get('Authorization') ?? '').trim());
    if (!match) throw new ApiError(401, 'unauthorized', '需要權杖');
    const oldHash = await sha256Hex(match[1]);
    const device = await this.repo.deviceByTokenHash(oldHash);
    const now = nowMs();
    if (!device || device.token_expires_at === null || Number(device.token_expires_at) <= now || !device.identity
      || webSessionKind(device.web_session) !== null) {
      throw new ApiError(401, 'unauthorized', '權杖無效或已過期，請重新登入');
    }
    if (device.platform !== 'web') throw new ApiError(403, 'not_web_session', '只有網頁管理的登入可以轉換');
    const token = newToken();
    const until = now + WEB_SESSION_LIFETIME[kind].maxMs;
    const expiresAt = webExpiry(kind, now, until);
    if (!(await this.repo.upgradeWebSession(device.device_id, oldHash, { tokenHash: await sha256Hex(token), kind, until, expiresAt }, now))) {
      throw new ApiError(401, 'unauthorized', '權杖無效或已過期，請重新登入');
    }
    await this.auditOp({ deviceId: device.device_id, deviceName: device.name }, 'device', device.device_id, 'web-upgrade', { remember: kind === 'remember' });
    return this.webSessionResponse(request, token, device.device_id, kind, until, now);
  }

  /** 網頁登入成功：回應不含權杖（只在 Set-Cookie），附上這次登入的資訊與 CSRF 權杖。 */
  private async webSessionResponse(request: Request, token: string, deviceId: string, kind: WebSessionKind, until: number, now: number) {
    const device = (await this.repo.deviceById(deviceId))!;
    const role = (ROLES as readonly string[]).includes(device.role) ? device.role : 'viewer';
    const session: Session = {
      deviceId,
      identity: device.identity ?? '',
      deviceName: device.name,
      role,
      binding: role === 'driver' ? bindingOf(device) : null,
      tokenExpiresAt: Number(device.token_expires_at),
      web: { kind, until, csrf: await csrfToken(token) },
      activity: activityOf(device),
      mfaAt: mfaAtOf(device),
    };
    return json(await this.sessionJson(session), 200, { 'Set-Cookie': sessionCookie(request, token, kind, until, now) });
  }

  // ───────── 驗證 ─────────

  /** 有 Authorization 標頭時以權杖驗證（App）；否則以網頁管理的登入 Cookie 驗證。 */
  private async authenticate(request: Request, route: string): Promise<Session> {
    const header = (request.headers.get('Authorization') ?? '').trim();
    if (header === '') {
      const cookie = readSessionCookie(request);
      if (cookie !== null) return this.cookieSession(request, cookie, route);
    }
    const match = /^Bearer\s+([A-Za-z0-9_-]{20,200})$/.exec(header);
    if (!match) throw new ApiError(401, 'unauthorized', '需要權杖');
    const device = await this.repo.deviceByTokenHash(await sha256Hex(match[1]));
    const now = nowMs();
    // 網頁管理的 Cookie 權杖不能放在 Authorization 標頭使用（期限與 CSRF 檢查只在 Cookie 的路徑）
    if (!device || device.token_expires_at === null || Number(device.token_expires_at) <= now || webSessionKind(device.web_session) !== null) {
      throw new ApiError(401, 'unauthorized', '權杖無效或已過期，請重新配對');
    }
    let expiresAt = Number(device.token_expires_at);
    if (device.last_seen_at === null || now - Number(device.last_seen_at) >= TOUCH_INTERVAL_MS) {
      // 1.1 的網頁權杖（存在瀏覽器）只更新最後使用時間、不再延長（docs/security-review.md §1）
      if (device.platform !== 'web') expiresAt = now + TOKEN_TTL_MS;
      await this.repo.touchDevice(device.device_id, now, expiresAt);
    }
    const role = (ROLES as readonly string[]).includes(device.role) ? device.role : 'viewer';
    if (!device.identity) throw new ApiError(401, 'unauthorized', '權杖無效或已過期，請重新配對');
    return {
      deviceId: device.device_id,
      identity: device.identity,
      deviceName: device.name,
      role,
      binding: role === 'driver' ? bindingOf(device) : null,
      tokenExpiresAt: expiresAt,
      web: null,
      activity: activityOf(device),
      mfaAt: mfaAtOf(device),
    };
  }

  /**
   * 網頁管理的登入 Cookie：閒置期限與登入期限；非 GET 的請求檢查 CSRF 權杖、Sec-Fetch-Site 與 JSON 本體
   * （檢查不通過時不延長期限）。
   */
  private async cookieSession(request: Request, token: string, route: string): Promise<Session> {
    const device = await this.repo.deviceByTokenHash(await sha256Hex(token));
    const now = nowMs();
    const kind = device ? webSessionKind(device.web_session) : null;
    if (!device || kind === null || device.token_expires_at === null || Number(device.token_expires_at) <= now || !device.identity) {
      throw new ApiError(401, 'unauthorized', '登入已失效，請重新登入');
    }
    const csrf = await csrfToken(token);
    const method = request.method.toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      if (!constantTimeEqual((request.headers.get(CSRF_HEADER) ?? '').trim(), csrf) || crossSite(request)) {
        await this.auditDenied({ deviceId: device.device_id, deviceName: device.name }, `${method} ${route}`, 'csrf');
        throw new ApiError(403, 'csrf_failed', '請求來源驗證失敗，請重新整理網頁後再試');
      }
      const length = Number(request.headers.get('Content-Length') ?? '0');
      if (((request.headers.get('Content-Type') ?? '') !== '' || length > 0) && !isJsonContent(request)) {
        throw new ApiError(415, 'unsupported_media_type', '請求本體必須是 JSON（Content-Type: application/json）');
      }
    }
    const until = Number(device.session_until ?? 0);
    let expiresAt = Number(device.token_expires_at);
    if (device.last_seen_at === null || now - Number(device.last_seen_at) >= WEB_TOUCH_INTERVAL_MS) {
      expiresAt = webExpiry(kind, now, until);
      await this.repo.touchDevice(device.device_id, now, expiresAt);
    }
    const role = (ROLES as readonly string[]).includes(device.role) ? device.role : 'viewer';
    return {
      deviceId: device.device_id,
      identity: device.identity,
      deviceName: device.name,
      role,
      binding: role === 'driver' ? bindingOf(device) : null,
      tokenExpiresAt: expiresAt,
      web: { kind, until, csrf },
      activity: activityOf(device),
      mfaAt: mfaAtOf(device),
    };
  }

  /**
   * 裝置活動（1.3.0）：App 回報的版本有變時更新；同步（快照、增量）的時間最多每 5 分鐘寫入一次。
   * 只是管理用的紀錄：寫入失敗不影響這個請求。
   */
  private async trackActivity(s: Session, request: Request, route: string): Promise<void> {
    const now = nowMs();
    // 沒有回報（換回舊版 App）時改回未知，不留著過時的版本
    const client = s.web ? null : parseClient(request.headers.get(CLIENT_HEADER));
    const known = s.activity.client;
    const changed = !s.web && (client?.version !== known?.version || client?.os !== known?.os);
    const syncing = (route === 'snapshot' || route === 'changes') && now - (s.activity.lastSyncAt ?? 0) >= ACTIVITY_INTERVAL_MS;
    if (!changed && !syncing) return;
    try {
      await this.repo.recordActivity(s.deviceId, { ...(changed ? { client } : {}), ...(syncing ? { syncAt: now } : {}) });
    } catch (e) {
      console.error('[fleetdispatch-server] 裝置活動', e);
    }
  }

  private async sessionJson(s: Session) {
    return {
      deviceId: s.deviceId,
      deviceName: s.deviceName,
      role: s.role,
      driverBinding: s.binding,
      server: await this.serverJson(),
      tokenExpiresAt: s.tokenExpiresAt,
      // 網頁管理的登入（1.2.0）：種類、登入期限與 CSRF 權杖；App 的回應沒有這個欄位
      ...(s.web ? { web: { remember: s.web.kind === 'remember', sessionUntil: s.web.until, csrfToken: s.web.csrf } } : {}),
    };
  }

  private async unpairSelf(request: Request, s: Session): Promise<Response> {
    if (!(await this.repo.revokeDevice(s.deviceId, nowMs()))) {
      return this.refuseLastAdmin(s, s.deviceId, 'unpair', '最後一位可以使用的管理員不能解除配對');
    }
    await this.auditOp(s, 'device', s.deviceId, 'unpair', { role: s.role, web: s.web !== null });
    // 網頁管理登出：同時刪除登入 Cookie
    return noContent(s.web ? { 'Set-Cookie': clearSessionCookie(request) } : {});
  }

  // ───────── 兩步驟驗證（1.3.0，docs/protocol.md §7.12） ─────────

  private async totpEnforced(): Promise<boolean> {
    return !this.config.totpDisabled && (await this.repo.totpEnabled());
  }

  /**
   * 檢查請求帶的 `totp` 或 `recoveryCode`；沒有啟用（或部署設定暫停要求）時不檢查、回傳 null。
   * 驗證碼先登記一次嘗試再比對：同時送出很多請求也不會超過次數；同一組驗證碼只能用一次。
   */
  private async secondFactor(
    body: Record<string, unknown>, now: number, operation: 'pair' | 'web-login' | 'verify', actor: { deviceId: string; deviceName: string },
  ): Promise<Factor | null> {
    if (!(await this.totpEnforced())) return null;
    const totp = str(body.totp);
    const recovery = str(body.recoveryCode);
    if (!totp && !recovery) {
      // 配對碼正確、還沒有第二步（網頁登入的第一步也是）。不算失敗次數，所以另外計算每小時的上限
      if (operation !== 'verify' && (await this.repo.countFailedAudit(MISSING_FACTOR, now - 3600 * 1000)) < MAX_FAILED_AUDIT) {
        await this.auditOp(actor, 'device', '', operation, MISSING_FACTOR, 'failed');
      }
      throw new ApiError(403, 'totp_required', TOTP_REQUIRED);
    }
    const factor = recovery ? await this.checkRecoveryCode(recovery, now) : await this.checkTotp(totp!, now);
    if (factor) {
      await this.repo.settleAttempts(TOTP_KEY, factor === 'totp' ? now : null);
      return factor;
    }
    const entity = operation === 'verify' ? 'totp' : 'device';
    // 驗證碼本身的次數限制已經夠嚴格，一律記錄；恢復碼與配對碼共用每小時的上限
    if (!recovery || (await this.repo.failuresSince(now - 3600 * 1000)) <= MAX_FAILED_AUDIT) {
      await this.auditOp(actor, entity, '', operation, { reason: 'totp_invalid' }, 'failed');
    }
    throw new ApiError(403, 'totp_invalid', recovery ? '恢復碼錯誤或已經用過' : '驗證碼錯誤或已經用過，請等驗證器顯示下一組');
  }

  private async checkTotp(code: string, now: number): Promise<Factor | null> {
    if (!(await this.repo.reserveAttempt(TOTP_KEY, now, ATTEMPT_WINDOW_MS, MAX_TOTP_FAILURES))) {
      const oldest = (await this.repo.failures(TOTP_KEY, now - ATTEMPT_WINDOW_MS)).oldest ?? now;
      throw new ApiError(429, 'rate_limited', '驗證碼錯誤太多次，請稍後再試，或改用恢復碼', Math.max(1, Math.ceil((oldest + ATTEMPT_WINDOW_MS - now) / 1000)));
    }
    const digits = normalizeTotp(code);
    if (digits === null) return null;
    for (const a of await this.repo.listTotp()) {
      const step = totpStep(a.secret, digits, now);
      if (step !== null && (await this.repo.useTotp(a.id, step, now))) return 'totp';
    }
    return null;
  }

  private async checkRecoveryCode(code: string, now: number): Promise<Factor | null> {
    // 與驗證碼相同：先登記一次嘗試再比對，同時送出很多請求時也不會超過次數
    if (!(await this.repo.reserveAttempt(this.ip, now, ATTEMPT_WINDOW_MS, MAX_FAILURES))) {
      this.tooMany((await this.repo.failures(this.ip, now - ATTEMPT_WINDOW_MS)).oldest, now);
    }
    if (!(await this.repo.useRecoveryCode(await sha256Hex(normalizePairingCode(code)), now))) return null;
    await this.repo.releaseAttempt(this.ip, now);
    return 'recovery';
  }

  /** 管理驗證器的操作：每次都要帶驗證碼或恢復碼。通過後記下時間。 */
  private async stepUp(s: Session, body: Record<string, unknown>, now: number): Promise<Factor | null> {
    const factor = await this.secondFactor(body, now, 'verify', s);
    if (factor) await this.repo.setMfaAt(s.deviceId, now);
    return factor;
  }

  /** 敏感操作（建立管理員配對碼、提升為管理員、匯出、顯示個資）：這台裝置最近 15 分鐘內要通過過兩步驟驗證。 */
  private async requireRecent(s: Session): Promise<void> {
    if (s.mfaAt !== null && nowMs() - s.mfaAt < REAUTH_MS) return;
    if (await this.totpEnforced()) throw new ApiError(403, 'reauth_required', '這個操作需要重新驗證，請輸入驗證器 App 的 6 位數驗證碼');
  }

  private async totpStatus(s: Session) {
    const rows = await this.repo.listTotp();
    const verifiedUntil = s.mfaAt === null ? null : s.mfaAt + REAUTH_MS;
    return {
      enabled: rows.length > 0,
      // 部署設定暫停要求（驗證器與恢復碼都遺失時）
      suspended: this.config.totpDisabled,
      authenticators: rows.map((r) => ({
        id: r.id, label: r.label, createdAt: Number(r.confirmed_at), lastUsedAt: r.last_used_at === null ? null : Number(r.last_used_at),
      })),
      recoveryCodesLeft: rows.length > 0 ? await this.repo.recoveryCodesLeft() : 0,
      verifiedUntil: verifiedUntil !== null && verifiedUntil > nowMs() ? verifiedUntil : null,
    };
  }

  private async totpVerify(s: Session, body: Record<string, unknown>) {
    const now = nowMs();
    const factor = await this.stepUp(s, body, now);
    if (factor) await this.auditOp(s, 'totp', '', 'verify', { factor });
    return { verifiedUntil: factor ? now + REAUTH_MS : null };
  }

  private async totpEnroll(s: Session, body: Record<string, unknown>) {
    const label = cleanName(body.label, 50);
    if (!label) throw badRequest('label 必須是 1–50 個字元');
    const now = nowMs();
    if ((await this.repo.listTotp()).length >= MAX_AUTHENTICATORS) throw new ApiError(409, 'too_many_authenticators', `最多 ${MAX_AUTHENTICATORS} 個驗證器`);
    const factor = await this.stepUp(s, body, now);
    const id = crypto.randomUUID().toUpperCase();
    const secret = newTotpSecret();
    if (!(await this.repo.createTotp({ id, label, secret, createdBy: s.deviceId }, now, TOTP_PENDING_MS, factor === null && !this.config.totpDisabled))) {
      throw new ApiError(403, 'totp_required', TOTP_REQUIRED);
    }
    return { id, label, secret, uri: totpUri(secret, label, (await this.repo.meta()).name), expiresAt: now + TOTP_PENDING_MS };
  }

  /** 輸入第一組驗證碼之後才生效。主機的第一個驗證器同時產生恢復碼（只在這個回應出現一次；恢復碼已經用完時也重新產生）。 */
  private async totpConfirm(s: Session, rawId: string, body: Record<string, unknown>) {
    const id = normalizeUuid(rawId);
    const now = nowMs();
    const row = id === null ? null : await this.repo.pendingTotp(id, s.deviceId, now - TOTP_PENDING_MS);
    if (!row) throw new ApiError(404, 'not_found', '找不到這個驗證器，或登記已經逾時，請重新登記');
    const digits = normalizeTotp(str(body.totp) ?? '');
    const step = digits === null ? null : totpStep(row.secret, digits, now);
    if (step === null) throw new ApiError(403, 'totp_invalid', '驗證碼不符，請確認手機的時間是自動設定，再輸入目前顯示的驗證碼');
    if (!(await this.repo.confirmTotp(row.id, step, now))) throw new ApiError(404, 'not_found', '找不到這個驗證器，或登記已經逾時，請重新登記');
    await this.repo.setMfaAt(s.deviceId, now);
    const first = (await this.repo.listTotp()).length === 1;
    await this.auditOp(s, 'totp', row.id, first ? 'enable' : 'create', { label: row.label });
    const recoveryCodes = first || (await this.repo.recoveryCodesLeft()) === 0 ? await this.newRecoveryCodes(now) : null;
    return { ...(await this.totpStatus({ ...s, mfaAt: now })), recoveryCodes };
  }

  private async newRecoveryCodes(now: number): Promise<string[]> {
    const codes = Array.from({ length: RECOVERY_CODES }, newRecoveryCode);
    await this.repo.replaceRecoveryCodes(await Promise.all(codes.map((c) => sha256Hex(normalizePairingCode(c)))), now);
    return codes;
  }

  private async requireTotpEnabled(): Promise<void> {
    if (!(await this.repo.totpEnabled())) throw new ApiError(409, 'totp_not_enabled', '還沒有啟用兩步驟驗證');
  }

  private async totpRemove(s: Session, rawId: string, body: Record<string, unknown>) {
    const id = normalizeUuid(rawId);
    const rows = await this.repo.listTotp();
    const row = rows.find((r) => r.id === id);
    if (!row) throw new ApiError(404, 'not_found', '找不到這個驗證器');
    const last = () => new ApiError(409, 'last_authenticator', '這是最後一個驗證器；不再使用時請停用兩步驟驗證');
    if (rows.length === 1) throw last();
    const now = nowMs();
    const factor = await this.stepUp(s, body, now);
    if (!(await this.repo.removeTotp(row.id))) throw last();
    await this.auditOp(s, 'totp', row.id, 'delete', { label: row.label, ...factorNote(factor) });
    return this.totpStatus({ ...s, mfaAt: factor ? now : s.mfaAt });
  }

  private async totpRecoveryCodes(s: Session, body: Record<string, unknown>) {
    await this.requireTotpEnabled();
    const now = nowMs();
    const factor = await this.stepUp(s, body, now);
    const recoveryCodes = await this.newRecoveryCodes(now);
    await this.auditOp(s, 'totp', '', 'recovery-new', { count: recoveryCodes.length, ...factorNote(factor) });
    return { recoveryCodes };
  }

  private async totpDisable(s: Session, body: Record<string, unknown>) {
    await this.requireTotpEnabled();
    const factor = await this.stepUp(s, body, nowMs());
    await this.repo.clearTotp();
    await this.auditOp(s, 'totp', '', 'disable', factor ? { factor } : null);
    return this.totpStatus(s);
  }

  // ───────── 讀取 ─────────

  async snapshot(s: Session) {
    const cursor = await this.repo.currentSeq();
    const out: Record<string, unknown> = {};
    for (const e of ENTITIES) out[SNAPSHOT_KEYS[e]] = [];
    const revisions: Record<string, number> = {};
    for (const r of await this.repo.allLive()) {
      if (!r.payload || !visible(s, r)) continue;
      (out[SNAPSHOT_KEYS[r.entity]] as unknown[]).push(outgoingPayload(s, r.entity, r.id, r.payload));
      revisions[`${r.entity}:${r.id}`] = r.revision;
    }
    out.authoritative = true;
    // revisions（1.2.0）：每筆資料目前的版本（`<種類>:<UUID>`），用戶端修改時可帶 expectedRevision
    return { cursor, snapshot: out, revisions, session: await this.sessionJson(s) };
  }

  async changes(s: Session, url: URL) {
    const since = intParam(url, 'since', 0, 0, Number.MAX_SAFE_INTEGER);
    const limit = intParam(url, 'limit', 500, 1, 1000);
    const rows = await this.repo.changesSince(since, limit);
    const changes = [];
    for (const r of rows) {
      if (!visible(s, r)) continue;
      changes.push({
        seq: r.seq,
        entity: r.entity,
        id: r.id,
        deleted: r.deleted,
        modifiedAt: r.modifiedAt,
        revision: r.revision,
        payload: r.deleted || !r.payload ? null : outgoingPayload(s, r.entity, r.id, r.payload),
      });
    }
    const cursor = rows.length > 0 ? rows[rows.length - 1].seq : Math.min(since, await this.repo.currentSeq());
    return { changes, cursor, hasMore: rows.length === limit, session: await this.sessionJson(s) };
  }

  // ───────── 寫入 ─────────

  async events(s: Session, body: Record<string, unknown>) {
    const list = body.events;
    if (!Array.isArray(list)) throw badRequest('需要 events 陣列');
    if (list.length > LIMITS.maxEventsPerRequest) throw badRequest(`每次最多 ${LIMITS.maxEventsPerRequest} 筆事件`);
    await this.purgeProcessedOccasionally();
    const results: EventResult[] = [];
    for (const raw of list) results.push(await this.applyEvent(s, raw));
    if (results.some((r) => r.status === 'applied' && r.duplicate !== true)) {
      // 只是管理用的紀錄：失敗不影響已經套用的事件
      try {
        await this.repo.recordActivity(s.deviceId, { writeAt: nowMs() });
      } catch (e) {
        console.error('[fleetdispatch-server] 裝置活動', e);
      }
    }
    return { results, cursor: await this.repo.currentSeq() };
  }

  /** 已處理事件保留 30 天；有設定保留天數時刪除較舊的修改前後歷史。每個執行環境最多每小時清一次。 */
  private async purgeProcessedOccasionally(): Promise<void> {
    const now = nowMs();
    if (now - (lastPurge.get(this.repo.db) ?? 0) < 3600 * 1000) return;
    lastPurge.set(this.repo.db, now);
    await this.repo.purgeProcessed(now - PROCESSED_TTL_MS);
    if (this.config.historyRetentionDays > 0) await this.repo.purgeHistory(now - this.config.historyRetentionDays * 24 * 3600 * 1000);
  }

  /**
   * 套用一筆事件。冪等（1.2.0）：同一台裝置重送同一個事件 ID 時回傳第一次的結果，不重複寫入、不重複稽核。
   * 沒有套用（拒絕、衝突、略過）時在修改前後歷史留下摘要（主機上的內容、送來的內容、原因）。
   */
  private async applyEvent(s: Session, raw: unknown): Promise<EventResult> {
    const v = validateEvent(raw);
    if (!v.ok) return { id: v.id, status: 'rejected', reason: v.reason };
    const eventId = v.id.trim().length > 0 && v.id.length <= 100 ? v.id : null;
    if (eventId) {
      const prior = await this.repo.processedResult(s.deviceId, eventId);
      if (prior) {
        try {
          return { ...(JSON.parse(prior) as EventResult), duplicate: true };
        } catch {
          // 紀錄壞掉時重新處理（寫入本身仍受最後寫入者勝保護）
        }
      }
    }
    const { result, existing } = await this.applyValidated(s, v, raw, eventId);
    if (result.status !== 'applied') await this.recordOutcome(s, v, eventId, result, existing);
    return result;
  }

  /** 沒有套用的事件的摘要與冪等紀錄（同一個交易）。 */
  private async recordOutcome(s: Session, v: ValidEvent, eventId: string | null, result: EventResult, existing: StoredRecord | null) {
    const live = existing && !existing.deleted && existing.payload ? existing.payload : null;
    const attempted = v.op === 'delete' || result.reason === 'payload-too-large' || v.payload === null ? null : v.payloadText;
    await this.repo.recordOutcome({
      at: nowMs(),
      entity: v.entity,
      id: v.entityId,
      eventId,
      operation: v.op,
      actor: { identity: s.identity, deviceId: s.deviceId, name: s.deviceName },
      beforeText: live ? JSON.stringify(live) : null,
      attemptedText: attempted,
      changedFields: attempted === null ? null : changedFields(live, v.payload),
      reason: result.reason ?? (v.op === 'delete' ? 'not-found' : 'stale'),
      revision: existing?.revision ?? 0,
      outcome: result.status as 'rejected' | 'conflict' | 'ignored',
      processed: eventId
        ? { deviceId: s.deviceId, eventId, status: result.status, reason: result.reason ?? null, resultJson: JSON.stringify(result) }
        : null,
    });
  }

  private async applyValidated(
    s: Session, v: ValidEvent, raw: unknown, eventId: string | null,
  ): Promise<{ result: EventResult; existing: StoredRecord | null }> {
    const done = (result: EventResult, existing: StoredRecord | null = null) => ({ result, existing });
    if (v.payloadText.length > LIMITS.maxPayloadBytes) return done({ id: v.id, status: 'rejected', reason: 'payload-too-large' });
    const expectedRevision = optionalRevision(raw);
    if (expectedRevision === undefined) return done({ id: v.id, status: 'rejected', reason: 'invalid-expected-revision' });
    const actor = { identity: s.identity, deviceId: s.deviceId, name: s.deviceName };

    // 樂觀並行控制：讀取 → 授權 → 以讀到的序號為條件寫入；期間被別的請求改過就重讀、重新授權（授權與寫入看到同一個版本）。
    for (let attempt = 0; attempt < 3; attempt++) {
      const existing = await this.repo.getRecord(v.entity, v.entityId);
      const decision = authorize(s, v.entity, v.op, v.payload, existing);
      if (!decision.allow) return done({ id: v.id, status: 'rejected', reason: decision.reason }, existing);
      const live = existing && !existing.deleted ? existing : null;
      const currentRevision = existing?.revision ?? 0;
      if (expectedRevision !== null && expectedRevision !== currentRevision) {
        return done({
          id: v.id,
          status: 'conflict',
          reason: 'revision-mismatch',
          revision: currentRevision,
          current: existing ? { revision: existing.revision, modifiedAt: existing.modifiedAt, deleted: existing.deleted } : undefined,
        }, existing);
      }
      const now = nowMs();
      const nowApple = msToApple(now);
      const nextRevision = currentRevision + 1;
      const processed = (result: EventResult) => (eventId ? { deviceId: s.deviceId, eventId, resultJson: JSON.stringify(result) } : null);

      if (v.op === 'delete') {
        if (!live) return done({ id: v.id, status: 'ignored' }, existing);
        // 伺服器端的業務規則（1.2.0）：還有進行中車趟的車輛不能刪除（App 也有相同規則）。
        const plate = v.entity === 'vehicle' && live.vehiclePlate ? live.vehiclePlate : null;
        if (plate && (await this.repo.activeTripsOfPlate(plate)) > 0) {
          return done({ id: v.id, status: 'rejected', reason: 'vehicle-has-active-trips' }, existing);
        }
        const at = Math.min(v.timestamp, nowApple);
        const result: EventResult = { id: v.id, status: 'applied', revision: nextRevision };
        // 刪除、連鎖刪除（集合式）、歷史、稽核紀錄、即時位置、冪等紀錄在同一個交易：不會只刪一半。
        const ok = await this.repo.writeAll({
          expect: [{ entity: v.entity, id: v.entityId, seq: live.seq, live: true }],
          conditions: plate ? [Repo.noActiveTrips(plate)] : [],
          writes: [{
            entity: v.entity, id: v.entityId, operation: 'delete', payloadText: null, modifiedAt: at, fields: live, actor, source: 'app',
            eventId, reason: null, nextRevision, changedFields: null, auditSummary: '',
          }],
          cascade: plate ? { plate, entities: VEHICLE_CHILDREN, at, actor } : null,
          processed: processed(result),
          extra: v.entity === 'trip' ? [{ sql: 'DELETE FROM fd_locations WHERE trip_id = ?', params: [v.entityId] }] : [],
          now,
        });
        if (!ok) continue;
        return done(result, existing);
      }

      // 建立／修改：時間校正 → 最後寫入者勝（SQL 中的條件式寫入）。
      const payload = { ...v.payload! };
      let timestamp = v.timestamp;
      let payloadText = v.payloadText;
      let restamped = false;
      const modified = num(payload.lastModifiedAt)!;
      if (timestamp > nowApple || modified > nowApple) {
        timestamp = Math.min(timestamp, nowApple);
        payload.lastModifiedAt = Math.min(modified, nowApple);
        payloadText = JSON.stringify(payload);
        restamped = true;
      }
      // 最後寫入者勝：墓碑的修改時間是刪除的時間，比刪除舊的修改不會讓資料復活。
      if (existing && !(timestamp > existing.modifiedAt)) return done({ id: v.id, status: 'ignored' }, existing);
      const result: EventResult = { id: v.id, status: 'applied', revision: nextRevision };
      if (restamped) result.event = { ...(raw as SyncEvent), timestamp, payloadJSON: payloadText };
      const ok = await this.repo.writeRecord({
        entity: v.entity, id: v.entityId, operation: live ? 'update' : 'create', payloadText,
        modifiedAt: num(payload.lastModifiedAt)!, eventTime: timestamp, fields: scopeFields(v.entity, payload), actor, source: 'app',
        eventId, reason: null, expectedSeq: existing?.seq ?? null, nextRevision, changedFields: changedFields(live?.payload ?? null, payload),
        processed: processed(result), now,
      });
      if (!ok) continue;
      await this.logAudit(s, v.entity, v.entityId, live ? 'update' : 'create', payloadText, now);
      if (v.entity === 'trip' && payload.isCompleted === true) await this.repo.deleteLocation(v.entityId);
      return done(result, existing);
    }
    // 同一筆資料被連續改動：整批請求稍後重送（事件冪等，重送安全）
    throw new ApiError(503, 'busy', '主機忙碌，請稍後再試', 1);
  }

  private async logAudit(s: Session, entity: Entity, id: string, operation: string, payloadText: string, now: number) {
    await this.repo.addAudit({
      at: now,
      device_id: s.deviceId,
      device_name: s.deviceName,
      entity,
      entity_id: id,
      operation,
      // 駕駛人只留 UUID 與姓名（不把個資寫進稽核紀錄）
      summary: auditSummary(entity, payloadText),
    });
  }

  // ───────── 即時位置 ─────────

  private async postLocation(s: Session, body: Record<string, unknown>): Promise<Response> {
    const tripId = normalizeUuid(body.tripUUID);
    const lat = num(body.latitude);
    const lon = num(body.longitude);
    const ts = num(body.timestamp);
    if (!tripId || lat === null || lon === null || ts === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      throw badRequest('需要 tripUUID、latitude、longitude、timestamp');
    }
    const trip = await this.repo.getRecord('trip', tripId);
    const open = trip !== null && !trip.deleted && trip.payload !== null && trip.payload.isCompleted !== true;
    if (!trip || !open || !visible(s, trip)) {
      if (open) await this.auditDenied(s, 'POST locations', 'scope');
      throw new ApiError(403, 'forbidden', '車趟不存在、已完成或不在你的範圍');
    }
    const speed = num(body.speed);
    const course = num(body.course);
    await this.repo.upsertLocation({
      trip_id: tripId,
      device_id: s.deviceId,
      device_name: s.deviceName,
      plate: trip.vehiclePlate,
      latitude: lat,
      longitude: lon,
      speed: speed !== null && speed >= 0 ? speed : null,
      course: course !== null && course >= 0 ? course : null,
      ts,
      updated_at: nowMs(),
    });
    return noContent();
  }

  private async locations(s: Session) {
    const now = nowMs();
    const rows = await this.repo.listLocations(now - LOCATION_TTL_MS);
    const out = [];
    for (const r of rows) {
      if (s.role === 'driver') {
        const trip = await this.repo.getRecord('trip', r.trip_id);
        if (!trip || !visible(s, trip)) continue;
      }
      out.push({
        tripUUID: r.trip_id,
        deviceId: r.device_id,
        deviceName: r.device_name,
        plateNumber: r.plate,
        latitude: Number(r.latitude),
        longitude: Number(r.longitude),
        speed: r.speed === null ? null : Number(r.speed),
        course: r.course === null ? null : Number(r.course),
        timestamp: Number(r.ts),
        stale: now - Number(r.updated_at) > LOCATION_STALE_MS,
      });
    }
    return { locations: out };
  }

  // ───────── 管理 ─────────

  private async patchDevice(s: Session, rawId: string, body: Record<string, unknown>) {
    const id = normalizeUuid(rawId);
    if (!id) throw badRequest('裝置 ID 必須是 UUID');
    const d = await this.repo.deviceById(id);
    if (!d) throw new ApiError(404, 'not_found', '找不到這台裝置');
    let role: Role = d.role;
    if (body.role !== undefined) {
      if (!(ROLES as readonly unknown[]).includes(body.role)) throw badRequest('role 必須是 admin、driver 或 viewer');
      role = body.role as Role;
    }
    let binding = bindingOf(d);
    if (body.driverBinding !== undefined) {
      const b = parseBinding(body.driverBinding);
      if (b === undefined) throw badRequest('driverBinding 必須是 {driverUuid, driverName} 或 null');
      binding = b;
    }
    if (role !== 'driver') binding = null;
    if (role === 'admin' && d.role !== 'admin') await this.requireRecent(s);
    // 最後一位管理員的檢查在同一句 SQL（兩位管理員同時互相降級時不會一個都不剩）
    const codes = await this.repo.updateDevice(id, role, binding, nowMs(), s.deviceId);
    if (codes === null) {
      await this.requireCallerAdmin(s);
      return this.refuseLastAdmin(s, id, 'update', '最後一位可以使用的管理員不能降級');
    }
    const before = bindingOf(d);
    if (role !== d.role || JSON.stringify(binding) !== JSON.stringify(before)) {
      await this.auditOp(s, 'device', id, 'update', {
        name: d.name, from: { role: d.role, driverBinding: before }, to: { role, driverBinding: binding }, ...codesNote(codes),
      });
    }
    return deviceJson((await this.repo.deviceById(id))!);
  }

  /** 寫入沒有成功時確認是不是呼叫者在處理期間被撤銷或降級。 */
  private async requireCallerAdmin(s: Session): Promise<void> {
    if (!(await this.repo.isUsableAdmin(s.deviceId, nowMs()))) throw new ApiError(401, 'unauthorized', '權杖無效或已過期，請重新配對');
  }

  private async deleteDevice(s: Session, rawId: string): Promise<Response> {
    const id = normalizeUuid(rawId);
    if (!id) throw badRequest('裝置 ID 必須是 UUID');
    const d = await this.repo.deviceById(id);
    if (!d) throw new ApiError(404, 'not_found', '找不到這台裝置');
    if (d.revoked_at === null) {
      const codes = await this.repo.revokeByAdmin(id, nowMs());
      if (codes === null) return this.refuseLastAdmin(s, id, 'revoke', '最後一位可以使用的管理員不能解除配對');
      await this.auditOp(s, 'device', id, 'revoke', { name: d.name, role: d.role, platform: d.platform, ...codesNote(codes) });
    } else {
      // 自己登出的裝置留下的配對碼（docs/authorization.md §5）：管理員撤銷時一併刪除
      const codes = await this.repo.dropCodesOf(id, nowMs());
      if (codes > 0) await this.auditOp(s, 'device', id, 'revoke', { name: d.name, role: d.role, platform: d.platform, codes });
    }
    return noContent();
  }

  private async createCode(s: Session, body: Record<string, unknown>) {
    if (!(ROLES as readonly unknown[]).includes(body.role)) throw badRequest('role 必須是 admin、driver 或 viewer');
    const role = body.role as Role;
    let binding: DriverBinding | null = null;
    if (body.driverBinding !== undefined && body.driverBinding !== null) {
      const b = parseBinding(body.driverBinding);
      if (!b) throw badRequest('driverBinding 必須是 {driverUuid, driverName}');
      binding = role === 'driver' ? b : null;
    }
    const ttl = body.ttlMinutes === undefined ? 1440 : num(body.ttlMinutes);
    if (ttl === null || !Number.isInteger(ttl) || ttl < 5 || ttl > 10080) throw badRequest('ttlMinutes 必須是 5–10080 的整數');
    const label = typeof body.label === 'string' ? body.label.trim().slice(0, 100) : '';
    if (role === 'admin') await this.requireRecent(s);
    const now = nowMs();
    const code = newPairingCode();
    const id = crypto.randomUUID().toUpperCase();
    const expiresAt = now + ttl * 60 * 1000;
    const created = await this.repo.createCode({
      id,
      code_hash: await sha256Hex(normalizePairingCode(code)),
      role,
      driver_uuid: binding?.driverUuid ?? null,
      driver_name: binding?.driverName ?? null,
      label,
      created_by: s.deviceId,
      created_at: now,
      expires_at: expiresAt,
    });
    if (!created) await this.requireCallerAdmin(s);
    await this.auditOp(s, 'pairingCode', id, 'create', { role, driverBinding: binding, label, expiresAt });
    return { id, code, role, driverBinding: binding, label, expiresAt };
  }

  private async listCodes() {
    const rows = await this.repo.listCodes(nowMs());
    return {
      codes: rows.map((r) => ({
        id: r.id,
        label: r.label,
        role: r.role,
        driverBinding: r.role === 'driver' ? bindingOf(r) : null,
        createdAt: Number(r.created_at),
        expiresAt: Number(r.expires_at),
      })),
    };
  }

  private async deleteCode(s: Session, rawId: string): Promise<Response> {
    const id = normalizeUuid(rawId);
    if (!id || (await this.repo.deleteCode(id)) === 0) throw new ApiError(404, 'not_found', '找不到這個配對碼');
    await this.auditOp(s, 'pairingCode', id, 'delete', null);
    return noContent();
  }

  private async rename(s: Session, body: Record<string, unknown>) {
    const name = cleanName(body.name, 100);
    if (!name) throw badRequest('name 必須是 1–100 個字元');
    const meta = await this.repo.meta();
    await this.repo.setName(name);
    if (meta.name !== name) await this.auditOp(s, 'server', meta.serverId, 'rename', { from: meta.name, to: name });
    return this.info();
  }

  /**
   * 修改前後歷史（1.2.0；只有管理員）：依種類、資料 ID、套用結果、來源篩選，新到舊分頁。
   * 駕駛人的個資預設遮蔽；`pii=1` 顯示完整內容，並在稽核紀錄留下「檢視個資」。
   */
  private async history(s: Session, url: URL) {
    const limit = intParam(url, 'limit', 50, 1, 200);
    const beforeRaw = url.searchParams.get('before');
    const before = beforeRaw === null || beforeRaw === '' ? null : intParam(url, 'before', 0, 0, Number.MAX_SAFE_INTEGER);
    const entityRaw = url.searchParams.get('entity');
    if (entityRaw !== null && !(ENTITIES as readonly string[]).includes(entityRaw)) throw badRequest('entity 不正確');
    const idRaw = url.searchParams.get('id');
    const id = idRaw === null ? null : normalizeUuid(idRaw);
    if (idRaw !== null && id === null) throw badRequest('id 必須是 UUID');
    const outcome = url.searchParams.get('outcome');
    if (outcome !== null && outcome !== '' && outcome !== 'applied' && outcome !== 'notApplied') throw badRequest('outcome 必須是 applied 或 notApplied');
    const source = url.searchParams.get('source');
    if (source !== null && source !== '' && !['app', 'web', 'api', 'cascade'].includes(source)) throw badRequest('source 不正確');
    const pii = url.searchParams.get('pii') === '1';
    if (pii) await this.requireRecent(s);
    const rows = await this.repo.listHistory({
      entity: entityRaw as Entity | null, id, before, limit,
      outcome: outcome === 'applied' || outcome === 'notApplied' ? outcome : null,
      source: source === null || source === '' ? null : source,
    });
    if (pii) {
      await this.repo.addAudit({
        at: nowMs(), device_id: s.deviceId, device_name: s.deviceName, entity: entityRaw ?? 'history', entity_id: id ?? '',
        operation: 'view-pii', summary: '',
      });
    }
    return {
      entries: rows.map((r) => historyJson(r, pii)),
      next: rows.length === limit ? Number(rows[rows.length - 1].id) : null,
      // 1.2.0：保留天數（0 是不自動刪除）
      retentionDays: this.config.historyRetentionDays,
    };
  }

  private async audit(url: URL) {
    const limit = intParam(url, 'limit', 100, 1, 500);
    const beforeRaw = url.searchParams.get('before');
    const before = beforeRaw === null || beforeRaw === '' ? null : intParam(url, 'before', 0, 0, Number.MAX_SAFE_INTEGER);
    const rows = await this.repo.listAudit(auditFilter(url), before, limit);
    return {
      entries: rows.map(auditJson),
      next: rows.length === limit ? Number(rows[rows.length - 1].id) : null,
    };
  }
}

/** 部署環境的進入點：處理一個請求。 */
export function handleRequest(request: Request, ctx: RequestContext): Promise<Response> {
  return new Api(ctx).handle(request);
}

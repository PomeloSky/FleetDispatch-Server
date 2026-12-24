// 主機管理（1.3.0；規格 docs/protocol.md §7.9 起）：主機健康、網頁工作階段、操作稽核。只有管理員。

import { compatibility } from './client-info.ts';
import type { AuditFilter, AuditRow, DeviceRow, Repo } from './db.ts';
import { SCHEMA_VERSION } from './db.ts';
import { csv, localDate, localTime, validTimeZone } from './reports.ts';
import type { ServerConfig, Session } from './types.ts';
import { ApiError, ENTITIES, VEHICLE_CHILDREN } from './types.ts';
import { badRequest, intParam, isObject, normalizeUuid, nowMs, parseObject } from './util.ts';
import { SERVER_VERSION } from './version.ts';
import { isLoopbackRequest, isSecureRequest, webSessionKind } from './web-session.ts';

const DAY = 24 * 3600 * 1000;
/** 超過這麼久沒有連線的有效裝置列為「很久沒有連線」。 */
export const STALE_DEVICE_MS = 14 * DAY;
/** 管理員的登入在這之內到期時提醒。 */
const ADMIN_EXPIRY_MS = 3 * DAY;

export interface HealthIssue {
  code: string;
  severity: 'error' | 'warning' | 'info';
  count: number;
}

const nullable = (v: number | null): number | null => (v === null ? null : Number(v));
export const isUsable = (d: DeviceRow, now: number): boolean =>
  d.revoked_at === null && d.token_hash !== null && Number(d.token_expires_at ?? 0) > now;

/** `GET /admin/health`（只讀取，不改資料） */
export async function health(repo: Repo, config: ServerConfig, request: Request) {
  const now = nowMs();
  const [db, schemaVersion, createdAt, counts, history, audit, processed, locations, cursor, lastWriteAt, outcomes, failures, denied, corrupt, orphans, devices, totp, recoveryCodes] = [
    await repo.db.describe(),
    await repo.schemaVersion(),
    await repo.metaValue('createdAt'),
    await repo.recordCounts(),
    await repo.count('fd_record_history'),
    await repo.count('fd_audit'),
    await repo.count('fd_processed_events'),
    await repo.count('fd_locations'),
    await repo.currentSeq(),
    await repo.lastRecordWrite(),
    await repo.appOutcomesSince(now - DAY),
    await repo.failuresSince(now - DAY),
    await repo.countAudit('denied', now - DAY),
    await repo.corruptRecords(),
    await repo.orphanRecords(VEHICLE_CHILDREN),
    await repo.listDevices(),
    await repo.listTotp(),
    await repo.recoveryCodesLeft(),
  ];
  const active = devices.filter((d) => isUsable(d, now));
  const admins = active.filter((d) => d.role === 'admin');
  const appAdmins = admins.filter((d) => d.platform !== 'web');
  const stale = active.filter((d) => now - Number(d.last_seen_at ?? d.paired_at) > STALE_DEVICE_MS);
  const byCompat = (c: string) => active.filter((d) => compatibility(d.platform, d.client_version) === c).length;
  const lastSyncAt = devices.reduce<number | null>((m, d) => (d.last_sync_at === null ? m : Math.max(m ?? 0, Number(d.last_sync_at))), null);
  const last24h = {
    applied: outcomes.get('applied') ?? 0, rejected: outcomes.get('rejected') ?? 0,
    conflict: outcomes.get('conflict') ?? 0, ignored: outcomes.get('ignored') ?? 0,
  };

  const issues: HealthIssue[] = [];
  const https = isSecureRequest(request);
  const add = (code: string, severity: HealthIssue['severity'], count: number) => {
    if (count > 0) issues.push({ code, severity, count });
  };
  add('schema-mismatch', 'error', schemaVersion === SCHEMA_VERSION ? 0 : 1);
  add('corrupt-records', 'error', corrupt);
  // 內部網路也算沒有加密；只有在主機上直接開啟（loopback）不提醒
  add('insecure-transport', 'warning', !https && !isLoopbackRequest(request) ? 1 : 0);
  add('proxy-untrusted', 'warning', config.trustedProxies === 0 && request.headers.has('X-Forwarded-For') ? 1 : 0);
  add('no-app-admin', 'warning', appAdmins.length === 0 ? 1 : 0);
  add('admin-expiring', 'warning', admins.length > 0 && admins.every((d) => Number(d.token_expires_at) - now < ADMIN_EXPIRY_MS) ? admins.length : 0);
  add('totp-suspended', 'warning', totp.length > 0 && config.totpDisabled ? 1 : 0);
  add('recovery-codes-low', 'warning', totp.length > 0 && recoveryCodes <= 2 ? 1 : 0);
  add('unsupported-clients', 'warning', byCompat('unsupported'));
  add('failed-logins', 'warning', failures >= 10 ? failures : 0);
  add('totp-off', 'info', totp.length === 0 ? 1 : 0);
  add('denied-requests', 'info', denied);
  add('conflicts', 'info', last24h.conflict);
  add('rejected-events', 'info', last24h.rejected);
  add('orphan-records', 'info', orphans);
  add('stale-devices', 'info', stale.length);

  return {
    time: now,
    server: {
      serverVersion: SERVER_VERSION, variant: config.variant, runtime: config.runtime, database: db.database,
      schemaVersion, expectedSchemaVersion: SCHEMA_VERSION, createdAt: createdAt === null ? null : Number(createdAt),
      historyRetentionDays: config.historyRetentionDays,
    },
    data: {
      records: ENTITIES.map((entity) => ({ entity, live: counts.get(entity)?.live ?? 0, deleted: counts.get(entity)?.deleted ?? 0 })),
      history, audit, processedEvents: processed, locations, databaseBytes: db.bytes, cursor,
    },
    sync: { lastWriteAt: nullable(lastWriteAt), lastSyncAt, last24h, failedLogins24h: failures, denied24h: denied },
    devices: {
      active: active.length, admins: admins.length, stale: stale.length, web: byCompat('web'), current: byCompat('current'),
      limited: byCompat('limited'), unsupported: byCompat('unsupported'), unknown: byCompat('unknown'),
    },
    security: { totp: totp.length > 0 && !config.totpDisabled, authenticators: totp.length, recoveryCodesLeft: totp.length > 0 ? recoveryCodes : 0, https, requireHttps: config.requireHttps },
    issues,
  };
}

// ───────── 網頁工作階段（1.3.0，docs/protocol.md §7.10） ─────────

/** 網頁管理的登入：1.2.0 起的 Cookie（session、remember）與 1.1 存在瀏覽器的權杖（legacy）；App 的配對不在內。 */
const isWebSession = (d: DeviceRow): boolean => d.platform === 'web';

/** `GET /admin/web-sessions`：目前有效的網頁登入，最近使用的在前。 */
export async function webSessions(repo: Repo, s: Session) {
  const now = nowMs();
  const rows = (await repo.listDevices()).filter((d) => isWebSession(d) && isUsable(d, now));
  return {
    sessions: rows.map((d) => ({
      deviceId: d.device_id,
      name: d.name,
      role: d.role,
      kind: webSessionKind(d.web_session) ?? 'legacy',
      current: d.device_id === s.deviceId,
      signedInAt: Number(d.paired_at),
      lastSeenAt: nullable(d.last_seen_at),
      expiresAt: Number(d.token_expires_at),
      sessionUntil: nullable(d.session_until),
    })).sort((a, b) => (b.lastSeenAt ?? 0) - (a.lastSeenAt ?? 0) || (a.deviceId < b.deviceId ? -1 : 1)),
  };
}

/** `DELETE /admin/web-sessions/{id}`：只接受網頁登入（App 的配對回 404）；自己這一個請用登出。 */
export async function revokeWebSession(repo: Repo, s: Session, rawId: string): Promise<{ device: DeviceRow; codes: number }> {
  const id = normalizeUuid(rawId);
  if (!id) throw badRequest('工作階段 ID 必須是 UUID');
  const now = nowMs();
  const d = await repo.deviceById(id);
  if (!d || !isWebSession(d) || !isUsable(d, now)) throw new ApiError(404, 'not_found', '找不到這個網頁登入（可能已經登出或過期）');
  if (id === s.deviceId) throw new ApiError(409, 'current_session', '這是目前使用的登入，請改用登出');
  const codes = await repo.revokeByAdmin(id, now);
  if (codes === null) throw new ApiError(409, 'last_admin', '最後一位可以使用的管理員不能解除配對');
  return { device: d, codes };
}

// ───────── 操作稽核（1.3.0，docs/protocol.md §7.11） ─────────

/** 匯出一次最多的筆數。 */
export const AUDIT_EXPORT_LIMIT = 20000;

/** 篩選條件（查詢與匯出共用）。 */
export function auditFilter(url: URL): AuditFilter {
  const p = url.searchParams;
  const get = (key: string) => {
    const v = p.get(key);
    return v === null || v === '' ? null : v;
  };
  const time = (key: string) => (get(key) === null ? null : intParam(url, key, 0, 0, Number.MAX_SAFE_INTEGER));
  const uuid = (key: string) => {
    const raw = get(key);
    if (raw === null) return null;
    const id = normalizeUuid(raw);
    if (!id) throw badRequest(`${key} 必須是 UUID`);
    return id;
  };
  const word = (key: string, max: number) => {
    const raw = get(key);
    if (raw !== null && (raw.length > max || !/^[A-Za-z-]+$/.test(raw))) throw badRequest(`${key} 不正確`);
    return raw;
  };
  const outcome = get('outcome');
  if (outcome !== null && outcome !== 'ok' && outcome !== 'failed') throw badRequest('outcome 必須是 ok 或 failed');
  const f = { from: time('from'), to: time('to'), deviceId: uuid('deviceId'), entityId: uuid('id'), entity: word('entity', 32), operation: word('operation', 16), outcome };
  if (f.from !== null && f.to !== null && f.to <= f.from) throw badRequest('to 必須大於 from');
  return f;
}

export const auditJson = (r: AuditRow) => ({
  id: Number(r.id),
  at: Number(r.at),
  deviceId: r.device_id,
  deviceName: r.device_name,
  entity: r.entity,
  entityId: r.entity_id,
  operation: r.operation,
  // 1.3.0：操作的結果（ok、failed）
  outcome: r.outcome,
  summary: r.summary,
});

/** 匯出的摘要只列這些欄位（其他欄位可能含行程、備註、位置等內容，不寫進匯出檔）。 */
const DIGEST_KEYS = [
  'plateNumber', 'vehiclePlateNumber', 'name', 'title', 'itemName', 'partNumber', 'status', 'isCompleted', 'role', 'platform', 'via', 'remember',
  'label', 'method', 'route', 'kind', 'factor', 'reason', 'count', 'codes', 'from', 'to',
];

export function auditDigest(summary: string): string {
  if (summary === '') return '';
  const p = parseObject(summary);
  if (!p) return '（內容過長，未列出）';
  const value = (v: unknown): string | null => {
    if (typeof v === 'string') return v === '' ? null : [...v].slice(0, 100).join('');
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    if (typeof v === 'number' && Number.isInteger(v)) return String(v);
    if (isObject(v)) return typeof v.role === 'string' ? v.role : null;
    return null;
  };
  return DIGEST_KEYS.map((k) => [k, value(p[k])] as const).filter(([, v]) => v !== null).map(([k, v]) => `${k}=${v}`).join('; ');
}

/** `GET /admin/audit/export`：符合條件的稽核紀錄（新的在前）的 CSV。超過上限時拒絕，不產生不完整的檔案。 */
export async function auditCsv(repo: Repo, url: URL): Promise<{ filename: string; body: string; count: number; filter: AuditFilter }> {
  const filter = auditFilter(url);
  const tz = url.searchParams.get('tz') || 'UTC';
  if (!validTimeZone(tz)) throw badRequest('tz 必須是 IANA 時區名稱（例如 Asia/Taipei）');
  const rows = await repo.listAudit(filter, null, AUDIT_EXPORT_LIMIT + 1);
  if (rows.length > AUDIT_EXPORT_LIMIT) throw new ApiError(400, 'too_many_rows', `符合的紀錄超過 ${AUDIT_EXPORT_LIMIT} 筆，請縮小期間或條件後再匯出`);
  const body = csv(['編號', '日期', '時間', '操作者', '操作者裝置 ID', '動作', '資料種類', '資料 ID', '結果', '摘要'], rows.map((r) => [
    String(r.id), localDate(Number(r.at), tz), localTime(Number(r.at), tz), r.device_name, r.device_id, r.operation, r.entity, r.entity_id,
    r.outcome === 'failed' ? '失敗' : '成功', auditDigest(r.summary),
  ]));
  return { filename: `FleetDispatch_audit_${localDate(nowMs(), tz)}.csv`, body, count: rows.length, filter };
}

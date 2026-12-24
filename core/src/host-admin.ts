// 主機管理（1.3.0；規格 docs/protocol.md §7.9 起）：主機健康。只有管理員；只讀取，不改資料。

import { compatibility } from './client-info.ts';
import type { DeviceRow, Repo } from './db.ts';
import { SCHEMA_VERSION } from './db.ts';
import type { ServerConfig } from './types.ts';
import { ENTITIES, VEHICLE_CHILDREN } from './types.ts';
import { nowMs } from './util.ts';
import { SERVER_VERSION } from './version.ts';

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

/** `GET /admin/health` */
export async function health(repo: Repo, config: ServerConfig) {
  const now = nowMs();
  const [db, schemaVersion, createdAt, counts, history, audit, processed, locations, cursor, lastWriteAt, outcomes, failures, corrupt, orphans, devices] = [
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
    await repo.corruptRecords(),
    await repo.orphanRecords(VEHICLE_CHILDREN),
    await repo.listDevices(),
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
  const add = (code: string, severity: HealthIssue['severity'], count: number) => {
    if (count > 0) issues.push({ code, severity, count });
  };
  add('schema-mismatch', 'error', schemaVersion === SCHEMA_VERSION ? 0 : 1);
  add('corrupt-records', 'error', corrupt);
  add('no-app-admin', 'warning', appAdmins.length === 0 ? 1 : 0);
  add('admin-expiring', 'warning', admins.length > 0 && admins.every((d) => Number(d.token_expires_at) - now < ADMIN_EXPIRY_MS) ? admins.length : 0);
  add('unsupported-clients', 'warning', byCompat('unsupported'));
  add('failed-logins', 'warning', failures >= 10 ? failures : 0);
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
    sync: { lastWriteAt: nullable(lastWriteAt), lastSyncAt, last24h, failedLogins24h: failures },
    devices: {
      active: active.length, admins: admins.length, stale: stale.length, web: byCompat('web'), current: byCompat('current'),
      limited: byCompat('limited'), unsupported: byCompat('unsupported'), unknown: byCompat('unknown'),
    },
    issues,
  };
}

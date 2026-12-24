<?php

declare(strict_types=1);

namespace FleetDispatch;

/**
 * 主機管理（1.3.0；規格 docs/protocol.md §7.9 起；對應 core/src/host-admin.ts）：主機健康。只有管理員；只讀取，不改資料。
 */
final class HostAdmin
{
    private const DAY = 24 * 3600 * 1000;
    /** 超過這麼久沒有連線的有效裝置列為「很久沒有連線」。 */
    public const STALE_DEVICE_MS = 14 * self::DAY;
    /** 管理員的登入在這之內到期時提醒。 */
    private const ADMIN_EXPIRY_MS = 3 * self::DAY;

    /** @param array<string, mixed> $d */
    public static function isUsable(array $d, int $now): bool
    {
        return $d['revoked_at'] === null && $d['token_hash'] !== null && (int) ($d['token_expires_at'] ?? 0) > $now;
    }

    /**
     * GET /admin/health
     *
     * @return array<string, mixed>
     */
    public static function health(Repo $repo, Db $db, Config $config): array
    {
        $now = Util::nowMs();
        $info = $db->describe();
        $schemaVersion = $db->schemaVersion();
        $createdAt = $repo->metaValue('createdAt');
        $counts = $repo->recordCounts();
        $outcomes = $repo->appOutcomesSince($now - self::DAY);
        $failures = $repo->failuresSince($now - self::DAY);
        $devices = $repo->listDevices();

        $active = array_values(array_filter($devices, static fn (array $d): bool => self::isUsable($d, $now)));
        $admins = array_values(array_filter($active, static fn (array $d): bool => $d['role'] === 'admin'));
        $appAdmins = count(array_filter($admins, static fn (array $d): bool => $d['platform'] !== 'web'));
        $stale = count(array_filter($active, static fn (array $d): bool => $now - ($d['last_seen_at'] ?? $d['paired_at']) > self::STALE_DEVICE_MS));
        $compat = ['web' => 0, 'current' => 0, 'limited' => 0, 'unsupported' => 0, 'unknown' => 0];
        foreach ($active as $d) {
            $compat[ClientInfo::compatibility($d['platform'], $d['client_version'])]++;
        }
        $syncTimes = array_filter(array_column($devices, 'last_sync_at'), static fn (?int $t): bool => $t !== null);
        $last24h = [
            'applied' => $outcomes['applied'] ?? 0, 'rejected' => $outcomes['rejected'] ?? 0,
            'conflict' => $outcomes['conflict'] ?? 0, 'ignored' => $outcomes['ignored'] ?? 0,
        ];
        $expiring = $admins !== [] && array_filter($admins, static fn (array $d): bool => (int) $d['token_expires_at'] - $now >= self::ADMIN_EXPIRY_MS) === [];

        $issues = [];
        foreach ([
            ['schema-mismatch', 'error', $schemaVersion === Db::SCHEMA_VERSION ? 0 : 1],
            ['corrupt-records', 'error', $repo->corruptRecords()],
            ['no-app-admin', 'warning', $appAdmins === 0 ? 1 : 0],
            ['admin-expiring', 'warning', $expiring ? count($admins) : 0],
            ['unsupported-clients', 'warning', $compat['unsupported']],
            ['failed-logins', 'warning', $failures >= 10 ? $failures : 0],
            ['conflicts', 'info', $last24h['conflict']],
            ['rejected-events', 'info', $last24h['rejected']],
            ['orphan-records', 'info', $repo->orphanRecords(Rules::VEHICLE_CHILDREN)],
            ['stale-devices', 'info', $stale],
        ] as [$code, $severity, $count]) {
            if ($count > 0) {
                $issues[] = ['code' => $code, 'severity' => $severity, 'count' => $count];
            }
        }

        return [
            'time' => $now,
            'server' => [
                'serverVersion' => Version::SERVER_VERSION, 'variant' => 'php', 'runtime' => 'PHP ' . PHP_VERSION, 'database' => $info['database'],
                'schemaVersion' => $schemaVersion, 'expectedSchemaVersion' => Db::SCHEMA_VERSION, 'createdAt' => $createdAt === null ? null : (int) $createdAt,
                'historyRetentionDays' => $config->historyRetentionDays,
            ],
            'data' => [
                'records' => array_map(
                    static fn (string $e): array => ['entity' => $e, 'live' => $counts[$e]['live'] ?? 0, 'deleted' => $counts[$e]['deleted'] ?? 0],
                    Rules::ENTITIES,
                ),
                'history' => $repo->count('fd_record_history'), 'audit' => $repo->count('fd_audit'), 'processedEvents' => $repo->count('fd_processed_events'),
                'locations' => $repo->count('fd_locations'), 'databaseBytes' => $info['bytes'], 'cursor' => $repo->currentSeq(),
            ],
            'sync' => [
                'lastWriteAt' => $repo->lastRecordWrite(), 'lastSyncAt' => $syncTimes === [] ? null : max($syncTimes),
                'last24h' => $last24h, 'failedLogins24h' => $failures,
            ],
            'devices' => ['active' => count($active), 'admins' => count($admins), 'stale' => $stale] + $compat,
            'issues' => $issues,
        ];
    }
}

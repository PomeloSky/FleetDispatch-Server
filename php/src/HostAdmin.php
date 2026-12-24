<?php

declare(strict_types=1);

namespace FleetDispatch;

/**
 * 主機管理（1.3.0；規格 docs/protocol.md §7.9 起；對應 core/src/host-admin.ts）：主機健康、網頁工作階段、操作稽核。只有管理員。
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
     * GET /admin/health（只讀取，不改資料）
     *
     * @return array<string, mixed>
     */
    public static function health(Repo $repo, Db $db, Config $config, Request $req): array
    {
        $now = Util::nowMs();
        $info = $db->describe();
        $schemaVersion = $db->schemaVersion();
        $createdAt = $repo->metaValue('createdAt');
        $counts = $repo->recordCounts();
        $outcomes = $repo->appOutcomesSince($now - self::DAY);
        $failures = $repo->failuresSince($now - self::DAY);
        $denied = $repo->countAudit('denied', $now - self::DAY);
        $devices = $repo->listDevices();
        $authenticators = count($repo->listTotp());
        $recoveryCodes = $authenticators > 0 ? $repo->recoveryCodesLeft() : 0;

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
            // 內部網路也算沒有加密；只有在主機上直接開啟（loopback）不提醒
            ['insecure-transport', 'warning', !$req->isHttps() && !$req->isLoopback() ? 1 : 0],
            ['proxy-untrusted', 'warning', $config->trustedProxies === 0 && $req->header('X-Forwarded-For') !== null ? 1 : 0],
            ['no-app-admin', 'warning', $appAdmins === 0 ? 1 : 0],
            ['admin-expiring', 'warning', $expiring ? count($admins) : 0],
            ['totp-suspended', 'warning', $authenticators > 0 && $config->totpDisabled ? 1 : 0],
            ['recovery-codes-low', 'warning', $authenticators > 0 && $recoveryCodes <= 2 ? 1 : 0],
            ['unsupported-clients', 'warning', $compat['unsupported']],
            ['failed-logins', 'warning', $failures >= 10 ? $failures : 0],
            ['totp-off', 'info', $authenticators === 0 ? 1 : 0],
            ['denied-requests', 'info', $denied],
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
                'last24h' => $last24h, 'failedLogins24h' => $failures, 'denied24h' => $denied,
            ],
            'devices' => ['active' => count($active), 'admins' => count($admins), 'stale' => $stale] + $compat,
            'security' => ['totp' => $authenticators > 0 && !$config->totpDisabled, 'authenticators' => $authenticators, 'recoveryCodesLeft' => $recoveryCodes,
                'https' => $req->isHttps(), 'requireHttps' => $config->requireHttps],
            'issues' => $issues,
        ];
    }

    // ───────── 網頁工作階段（1.3.0，docs/protocol.md §7.10） ─────────

    /**
     * GET /admin/web-sessions：目前有效的網頁登入（Cookie 與 1.1 存在瀏覽器的權杖），最近使用的在前；App 的配對不在內。
     *
     * @return array<string, mixed>
     */
    public static function webSessions(Repo $repo, Session $s): array
    {
        $now = Util::nowMs();
        $out = [];
        foreach ($repo->listDevices() as $d) {
            if ($d['platform'] !== 'web' || !self::isUsable($d, $now)) {
                continue;
            }
            $out[] = [
                'deviceId' => $d['device_id'],
                'name' => $d['name'],
                'role' => $d['role'],
                'kind' => WebSession::kind($d['web_session']) ?? 'legacy',
                'current' => $d['device_id'] === $s->deviceId,
                'signedInAt' => $d['paired_at'],
                'lastSeenAt' => $d['last_seen_at'],
                'expiresAt' => (int) $d['token_expires_at'],
                'sessionUntil' => $d['session_until'],
            ];
        }
        usort($out, static fn (array $a, array $b): int => ($b['lastSeenAt'] ?? 0) <=> ($a['lastSeenAt'] ?? 0) ?: strcmp($a['deviceId'], $b['deviceId']));
        return ['sessions' => $out];
    }

    /**
     * DELETE /admin/web-sessions/{id}（在寫入交易中呼叫）：只接受網頁登入（App 的配對回 404）；自己這一個請用登出。
     *
     * @return array{device: array<string, mixed>, codes: int} 撤銷前的裝置與一併刪除的配對碼數量
     */
    public static function revokeWebSession(Repo $repo, Session $s, string $rawId): array
    {
        $id = Util::normalizeUuid($rawId);
        if ($id === null) {
            throw ApiError::badRequest('工作階段 ID 必須是 UUID');
        }
        $now = Util::nowMs();
        $d = $repo->deviceById($id);
        if ($d === null || $d['platform'] !== 'web' || !self::isUsable($d, $now)) {
            throw new ApiError(404, 'not_found', '找不到這個網頁登入（可能已經登出或過期）');
        }
        if ($id === $s->deviceId) {
            throw new ApiError(409, 'current_session', '這是目前使用的登入，請改用登出');
        }
        if ($d['role'] === 'admin' && $repo->countOtherAdmins($id, $now) === 0) {
            throw new ApiError(409, 'last_admin', '最後一位可以使用的管理員不能解除配對');
        }
        $repo->revokeDevice($id, $now);
        return ['device' => $d, 'codes' => $repo->dropCodesOf($id, $now)];
    }

    // ───────── 操作稽核（1.3.0，docs/protocol.md §7.11） ─────────

    /** 匯出一次最多的筆數。 */
    public const AUDIT_EXPORT_LIMIT = 20000;

    /** 匯出的摘要只列這些欄位（其他欄位可能含行程、備註、位置等內容，不寫進匯出檔）。 */
    private const DIGEST_KEYS = [
        'plateNumber', 'vehiclePlateNumber', 'name', 'title', 'itemName', 'partNumber', 'status', 'isCompleted', 'role', 'platform', 'via', 'remember',
        'label', 'method', 'route', 'kind', 'factor', 'reason', 'count', 'codes', 'from', 'to',
    ];

    /**
     * 篩選條件（查詢與匯出共用）；null 表示不限。
     *
     * @return array{from: int|null, to: int|null, deviceId: string|null, entityId: string|null, entity: string|null, operation: string|null, outcome: string|null}
     */
    public static function auditFilter(Request $req): array
    {
        $get = static function (string $key) use ($req): ?string {
            $v = $req->query($key);
            return $v === null || $v === '' ? null : $v;
        };
        $time = static fn (string $key): ?int => $get($key) === null ? null : Util::intParam($req, $key, 0, 0, Util::MAX_SAFE_INTEGER);
        $uuid = static function (string $key) use ($get): ?string {
            $raw = $get($key);
            if ($raw === null) {
                return null;
            }
            return Util::normalizeUuid($raw) ?? throw ApiError::badRequest("{$key} 必須是 UUID");
        };
        $word = static function (string $key, int $max) use ($get): ?string {
            $raw = $get($key);
            if ($raw !== null && (strlen($raw) > $max || preg_match('/^[A-Za-z-]+\z/', $raw) !== 1)) {
                throw ApiError::badRequest("{$key} 不正確");
            }
            return $raw;
        };
        $outcome = $get('outcome');
        if ($outcome !== null && $outcome !== 'ok' && $outcome !== 'failed') {
            throw ApiError::badRequest('outcome 必須是 ok 或 failed');
        }
        $f = [
            'from' => $time('from'), 'to' => $time('to'), 'deviceId' => $uuid('deviceId'), 'entityId' => $uuid('id'),
            'entity' => $word('entity', 32), 'operation' => $word('operation', 16), 'outcome' => $outcome,
        ];
        if ($f['from'] !== null && $f['to'] !== null && $f['to'] <= $f['from']) {
            throw ApiError::badRequest('to 必須大於 from');
        }
        return $f;
    }

    /**
     * @param array<string, mixed> $r
     * @return array<string, mixed>
     */
    public static function auditJson(array $r): array
    {
        return [
            'id' => (int) $r['id'],
            'at' => (int) $r['at'],
            'deviceId' => (string) $r['device_id'],
            'deviceName' => (string) $r['device_name'],
            'entity' => (string) $r['entity'],
            'entityId' => (string) $r['entity_id'],
            'operation' => (string) $r['operation'],
            // 1.3.0：操作的結果（ok、failed）
            'outcome' => (string) $r['outcome'],
            'summary' => (string) $r['summary'],
        ];
    }

    public static function auditDigest(string $summary): string
    {
        if ($summary === '') {
            return '';
        }
        $p = Json::decodeObject($summary);
        if ($p === null) {
            return '（內容過長，未列出）';
        }
        $out = [];
        foreach (self::DIGEST_KEYS as $k) {
            $v = $p->{$k} ?? null;
            $text = match (true) {
                is_string($v) => $v === '' ? null : (preg_match('/^.{1,100}/us', $v, $m) === 1 ? $m[0] : null),
                is_bool($v) => $v ? 'true' : 'false',
                is_int($v) => (string) $v,
                is_float($v) && is_finite($v) && floor($v) === $v && abs($v) < 1e15 => (string) (int) $v,
                $v instanceof \stdClass => is_string($v->role ?? null) ? $v->role : null,
                default => null,
            };
            if ($text !== null) {
                $out[] = $k . '=' . $text;
            }
        }
        return implode('; ', $out);
    }

    /**
     * GET /admin/audit/export：符合條件的稽核紀錄（新的在前）的 CSV。超過上限時拒絕，不產生不完整的檔案。
     *
     * @return array{filename: string, body: string, count: int, filter: array<string, mixed>}
     */
    public static function auditCsv(Repo $repo, Request $req): array
    {
        $filter = self::auditFilter($req);
        $tz = $req->query('tz');
        $tz = $tz === null || $tz === '' ? 'UTC' : $tz;
        if (!Reports::validTimeZone($tz)) {
            throw ApiError::badRequest('tz 必須是 IANA 時區名稱（例如 Asia/Taipei）');
        }
        $rows = $repo->listAudit($filter, null, self::AUDIT_EXPORT_LIMIT + 1);
        if (count($rows) > self::AUDIT_EXPORT_LIMIT) {
            throw new ApiError(400, 'too_many_rows', '符合的紀錄超過 ' . self::AUDIT_EXPORT_LIMIT . ' 筆，請縮小期間或條件後再匯出');
        }
        $lines = [];
        foreach ($rows as $r) {
            $at = (int) $r['at'];
            $lines[] = [
                (string) $r['id'], Reports::localDate($at, $tz), Reports::localTime($at, $tz), (string) $r['device_name'], (string) $r['device_id'],
                (string) $r['operation'], (string) $r['entity'], (string) $r['entity_id'], $r['outcome'] === 'failed' ? '失敗' : '成功',
                self::auditDigest((string) $r['summary']),
            ];
        }
        $body = Reports::csv(['編號', '日期', '時間', '操作者', '操作者裝置 ID', '動作', '資料種類', '資料 ID', '結果', '摘要'], $lines);
        return ['filename' => 'FleetDispatch_audit_' . Reports::localDate(Util::nowMs(), $tz) . '.csv', 'body' => $body, 'count' => count($rows), 'filter' => $filter];
    }
}

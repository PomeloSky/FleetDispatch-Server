<?php

declare(strict_types=1);

namespace FleetDispatch;

/**
 * 管理員的兩步驟驗證（1.3.0，docs/two-step.md、docs/protocol.md §7.12；行為與 core/src/handler.ts 相同）。
 * 這個主機沒有使用者帳號，所以驗證器屬於整台主機：每位管理員登記自己的驗證器，任何一個都能通過。
 */
final class TwoStep
{
    /** 登記之後要在這之內輸入第一組驗證碼。 */
    private const PENDING_MS = 15 * 60 * 1000;
    /** 通過驗證之後，這段時間內的敏感操作不用再輸入一次。 */
    private const REAUTH_MS = 15 * 60 * 1000;
    private const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
    /** 驗證碼每 15 分鐘最多錯幾次（整台主機合計）；恢復碼計入來源的失敗次數。 */
    private const MAX_FAILURES = 5;
    private const MAX_AUTHENTICATORS = 10;
    private const RECOVERY_CODES = 10;
    private const REQUIRED = '這台主機已啟用兩步驟驗證，請輸入驗證器 App 的 6 位數驗證碼或恢復碼';
    /** 驗證碼的嘗試次數在 fd_attempts 的鍵（不是 IP，不會與來源混淆）。 */
    private const KEY = 'totp:';

    /**
     * @param \Closure(string, string, string, string, string, array<string, mixed>|null, string): void $audit 裝置 ID、裝置名稱、種類、資料 ID、動作、摘要、結果
     */
    public function __construct(
        private readonly Repo $repo,
        private readonly Db $db,
        private readonly Config $config,
        private readonly string $ip,
        /** 同一個來源 15 分鐘內最多失敗幾次（與配對碼共用）。 */
        private readonly int $maxSourceFailures,
        private readonly \Closure $audit,
        private readonly int $maxFailedAudit,
    ) {
    }

    private function enforced(): bool
    {
        return !$this->config->totpDisabled && $this->repo->totpEnabled();
    }

    /** @param array<string, mixed>|null $summary */
    private function log(Session $s, string $id, string $operation, ?array $summary): void
    {
        ($this->audit)($s->deviceId, $s->deviceName, 'totp', $id, $operation, $summary === [] ? null : $summary, 'ok');
    }

    /** @return array{factor?: string} */
    public static function note(?string $factor): array
    {
        return $factor === null ? [] : ['factor' => $factor];
    }

    /**
     * 檢查請求帶的 totp 或 recoveryCode；沒有啟用（或部署設定暫停要求）時不檢查、回傳 null，通過時回傳 totp 或 recovery。
     * 不能在交易中呼叫（失敗的紀錄不能跟著回滾）。
     */
    public function secondFactor(\stdClass $body, int $now, string $operation, string $deviceId, string $deviceName): ?string
    {
        if (!$this->enforced()) {
            return null;
        }
        $totp = Util::str($body->totp ?? null);
        $recovery = Util::str($body->recoveryCode ?? null);
        if (($totp === null || $totp === '') && ($recovery === null || $recovery === '')) {
            // 配對碼正確、還沒有第二步（網頁登入的第一步也是）。不算失敗次數，所以另外計算每小時的上限
            $missing = ['reason' => 'totp_required'];
            if ($operation !== 'verify' && $this->repo->countFailedAudit($missing, $now - 3600 * 1000) < $this->maxFailedAudit) {
                ($this->audit)($deviceId, $deviceName, 'device', '', $operation, $missing, 'failed');
            }
            throw new ApiError(403, 'totp_required', self::REQUIRED);
        }
        $useRecovery = $recovery !== null && $recovery !== '';
        $factor = $useRecovery ? $this->checkRecoveryCode($recovery, $now) : $this->checkTotp((string) $totp, $now);
        if ($factor !== null) {
            $this->repo->settleAttempts(self::KEY, $factor === 'totp' ? $now : null);
            return $factor;
        }
        // 驗證碼本身的次數限制已經夠嚴格，一律記錄；恢復碼與配對碼共用每小時的上限
        if (!$useRecovery || $this->repo->failuresSince($now - 3600 * 1000) <= $this->maxFailedAudit) {
            ($this->audit)($deviceId, $deviceName, $operation === 'verify' ? 'totp' : 'device', '', $operation, ['reason' => 'totp_invalid'], 'failed');
        }
        throw new ApiError(403, 'totp_invalid', $useRecovery ? '恢復碼錯誤或已經用過' : '驗證碼錯誤或已經用過，請等驗證器顯示下一組');
    }

    /** 先登記一次嘗試再比對：同時送出很多請求時也不會超過次數。已達上限時回傳最早那一次的時間。 */
    private function reserve(string $key, int $max, int $now): int|false
    {
        return $this->db->transaction(function () use ($key, $max, $now): int|false {
            $f = $this->repo->failures($key, $now - self::ATTEMPT_WINDOW_MS);
            if ($f['count'] >= $max) {
                return $f['oldest'] ?? $now;
            }
            $this->repo->recordFailure($key, $now);
            return false;
        });
    }

    private function checkTotp(string $code, int $now): ?string
    {
        $oldest = $this->reserve(self::KEY, self::MAX_FAILURES, $now);
        if ($oldest !== false) {
            throw new ApiError(429, 'rate_limited', '驗證碼錯誤太多次，請稍後再試，或改用恢復碼',
                max(1, (int) ceil(($oldest + self::ATTEMPT_WINDOW_MS - $now) / 1000)));
        }
        $digits = Totp::normalize($code);
        if ($digits === null) {
            return null;
        }
        foreach ($this->repo->listTotp() as $a) {
            $step = Totp::step($a['secret'], $digits, $now);
            if ($step !== null && $this->repo->useTotp($a['id'], $step, $now)) {
                return 'totp';
            }
        }
        return null;
    }

    private function checkRecoveryCode(string $code, int $now): ?string
    {
        $oldest = $this->reserve($this->ip, $this->maxSourceFailures, $now);
        if ($oldest !== false) {
            throw new ApiError(429, 'rate_limited', '嘗試太多次，請稍後再試', max(1, (int) ceil(($oldest + self::ATTEMPT_WINDOW_MS - $now) / 1000)));
        }
        if ($this->repo->useRecoveryCode(Crypto::sha256Hex(Crypto::normalizePairingCode($code)), $now)) {
            $this->repo->releaseAttempt($this->ip, $now);
            return 'recovery';
        }
        return null;
    }

    /** 管理驗證器的操作：每次都要帶驗證碼或恢復碼。通過後記下時間。 */
    private function stepUp(Session $s, \stdClass $body, int $now): ?string
    {
        $factor = $this->secondFactor($body, $now, 'verify', $s->deviceId, $s->deviceName);
        if ($factor !== null) {
            $this->repo->setMfaAt($s->deviceId, $now);
        }
        return $factor;
    }

    /** 敏感操作（建立管理員配對碼、提升為管理員、匯出、顯示個資）：這台裝置最近 15 分鐘內要通過過兩步驟驗證。 */
    public function requireRecent(Session $s): void
    {
        if ($s->mfaAt !== null && Util::nowMs() - $s->mfaAt < self::REAUTH_MS) {
            return;
        }
        if ($this->enforced()) {
            throw new ApiError(403, 'reauth_required', '這個操作需要重新驗證，請輸入驗證器 App 的 6 位數驗證碼');
        }
    }

    /** @return array<string, mixed> */
    public function status(Session $s, ?int $mfaAt = null): array
    {
        $rows = $this->repo->listTotp();
        $at = $mfaAt ?? $s->mfaAt;
        $until = $at === null ? null : $at + self::REAUTH_MS;
        return [
            'enabled' => $rows !== [],
            // 部署設定暫停要求（驗證器與恢復碼都遺失時）
            'suspended' => $this->config->totpDisabled,
            'authenticators' => array_map(static fn (array $r): array => [
                'id' => $r['id'], 'label' => $r['label'], 'createdAt' => $r['confirmed_at'], 'lastUsedAt' => $r['last_used_at'],
            ], $rows),
            'recoveryCodesLeft' => $rows !== [] ? $this->repo->recoveryCodesLeft() : 0,
            'verifiedUntil' => $until !== null && $until > Util::nowMs() ? $until : null,
        ];
    }

    /** @return array{verifiedUntil: int|null} */
    public function verify(Session $s, \stdClass $body): array
    {
        $now = Util::nowMs();
        $factor = $this->stepUp($s, $body, $now);
        if ($factor !== null) {
            $this->log($s, '', 'verify', ['factor' => $factor]);
        }
        return ['verifiedUntil' => $factor !== null ? $now + self::REAUTH_MS : null];
    }

    /** @return array<string, mixed> */
    public function enroll(Session $s, \stdClass $body): array
    {
        $label = Util::cleanName($body->label ?? null, 50);
        if ($label === null) {
            throw ApiError::badRequest('label 必須是 1–50 個字元');
        }
        $now = Util::nowMs();
        if (count($this->repo->listTotp()) >= self::MAX_AUTHENTICATORS) {
            throw new ApiError(409, 'too_many_authenticators', '最多 ' . self::MAX_AUTHENTICATORS . ' 個驗證器');
        }
        $factor = $this->stepUp($s, $body, $now);
        $id = Crypto::uuid4();
        $secret = Totp::newSecret();
        $this->db->transaction(function () use ($id, $label, $secret, $s, $now, $factor): void {
            // 取得寫入鎖之後再看一次：這個請求進行中可能剛好啟用
            if ($factor === null && $this->enforced()) {
                throw new ApiError(403, 'totp_required', self::REQUIRED);
            }
            $this->repo->createTotp($id, $label, $secret, $s->deviceId, $now, self::PENDING_MS);
        });
        return [
            'id' => $id, 'label' => $label, 'secret' => $secret, 'uri' => Totp::uri($secret, $label, $this->repo->meta()['name']),
            'expiresAt' => $now + self::PENDING_MS,
        ];
    }

    /**
     * 輸入第一組驗證碼之後才生效。主機的第一個驗證器同時產生恢復碼（只在這個回應出現一次；恢復碼已經用完時也重新產生）。
     *
     * @return array<string, mixed>
     */
    public function confirm(Session $s, string $rawId, \stdClass $body): array
    {
        $id = Util::normalizeUuid($rawId);
        $now = Util::nowMs();
        $row = $id === null ? null : $this->repo->pendingTotp($id, $s->deviceId, $now - self::PENDING_MS);
        if ($row === null) {
            throw new ApiError(404, 'not_found', '找不到這個驗證器，或登記已經逾時，請重新登記');
        }
        $digits = Totp::normalize(Util::str($body->totp ?? null) ?? '');
        $step = $digits === null ? null : Totp::step($row['secret'], $digits, $now);
        if ($step === null) {
            throw new ApiError(403, 'totp_invalid', '驗證碼不符，請確認手機的時間是自動設定，再輸入目前顯示的驗證碼');
        }
        $codes = $this->db->transaction(function () use ($s, $row, $step, $now): ?array {
            if (!$this->repo->confirmTotp($row['id'], $step, $now)) {
                throw new ApiError(404, 'not_found', '找不到這個驗證器，或登記已經逾時，請重新登記');
            }
            $this->repo->setMfaAt($s->deviceId, $now);
            $first = count($this->repo->listTotp()) === 1;
            if ($first) {
                // 啟用兩步驟驗證：其他還沒完成的登記一併作廢
                $this->repo->deletePendingTotp();
            }
            $this->log($s, $row['id'], $first ? 'enable' : 'create', ['label' => $row['label']]);
            return $first || $this->repo->recoveryCodesLeft() === 0 ? $this->newRecoveryCodes($now) : null;
        });
        return $this->status($s, $now) + ['recoveryCodes' => $codes];
    }

    /** @return list<string> */
    private function newRecoveryCodes(int $now): array
    {
        $codes = [];
        for ($i = 0; $i < self::RECOVERY_CODES; $i++) {
            $codes[] = Crypto::randomCode(10);
        }
        $this->repo->replaceRecoveryCodes(array_map(static fn (string $c): string => Crypto::sha256Hex(Crypto::normalizePairingCode($c)), $codes), $now);
        return $codes;
    }

    private function requireEnabled(): void
    {
        if (!$this->repo->totpEnabled()) {
            throw new ApiError(409, 'totp_not_enabled', '還沒有啟用兩步驟驗證');
        }
    }

    /** @return array<string, mixed> */
    public function remove(Session $s, string $rawId, \stdClass $body): array
    {
        $id = Util::normalizeUuid($rawId);
        $rows = $this->repo->listTotp();
        $row = null;
        foreach ($rows as $r) {
            if ($r['id'] === $id) {
                $row = $r;
            }
        }
        if ($row === null) {
            throw new ApiError(404, 'not_found', '找不到這個驗證器');
        }
        $last = static fn (): ApiError => new ApiError(409, 'last_authenticator', '這是最後一個驗證器；不再使用時請停用兩步驟驗證');
        if (count($rows) === 1) {
            throw $last();
        }
        $now = Util::nowMs();
        $factor = $this->stepUp($s, $body, $now);
        $this->db->transaction(function () use ($s, $row, $factor, $last): void {
            if (count($this->repo->listTotp()) === 1) {
                throw $last();
            }
            $this->repo->deleteTotp($row['id']);
            $this->log($s, $row['id'], 'delete', ['label' => $row['label']] + self::note($factor));
        });
        return $this->status($s, $factor !== null ? $now : null);
    }

    /** @return array{recoveryCodes: list<string>} */
    public function recoveryCodes(Session $s, \stdClass $body): array
    {
        $this->requireEnabled();
        $now = Util::nowMs();
        $factor = $this->stepUp($s, $body, $now);
        $codes = $this->db->transaction(fn (): array => $this->newRecoveryCodes($now));
        $this->log($s, '', 'recovery-new', ['count' => count($codes)] + self::note($factor));
        return ['recoveryCodes' => $codes];
    }

    /** @return array<string, mixed> */
    public function disable(Session $s, \stdClass $body): array
    {
        $this->requireEnabled();
        $factor = $this->stepUp($s, $body, Util::nowMs());
        $this->db->transaction(fn () => $this->repo->clearTotp());
        $this->log($s, '', 'disable', self::note($factor));
        return $this->status($s);
    }
}

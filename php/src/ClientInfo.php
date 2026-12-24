<?php

declare(strict_types=1);

namespace FleetDispatch;

/**
 * 用戶端版本與相容性（1.3.0，docs/protocol.md §7.9；對應 core/src/client-info.ts）。App 以 X-FleetDispatch-Client 標頭回報
 * 自己的版本；舊版 App（8.1 以前）不送這個標頭，主機明確顯示「未知」，不從其他標頭猜測。
 */
final class ClientInfo
{
    public const HEADER = 'X-FleetDispatch-Client';

    private const FORMAT = '~^app/([0-9]{1,4}(?:\.[0-9]{1,4}){1,3})(?:\+([0-9]{1,9}))?(?:; ?([a-z]{1,20})/([0-9]{1,4}(?:\.[0-9]{1,4}){0,3}))?\z~';

    /**
     * 解析 `app/8.2.0+21; ios/19.1`；沒有標頭或格式不對時 null（格式不對不影響請求）。
     *
     * @return array{version: string, os: string|null}|null
     */
    public static function parse(?string $header): ?array
    {
        if ($header === null || strlen($header) > 100 || preg_match(self::FORMAT, trim($header), $m, PREG_UNMATCHED_AS_NULL) !== 1) {
            return null;
        }
        return [
            'version' => $m[1] . ($m[2] === null ? '' : '+' . $m[2]),
            'os' => ($m[3] ?? null) === null ? null : $m[3] . ' ' . $m[4],
        ];
    }

    /** current 完整支援、limited 可用但不使用版本與衝突、unsupported 比支援的版本舊、unknown 沒有回報、web 網頁管理。 */
    public static function compatibility(string $platform, ?string $version): string
    {
        if ($platform === 'web') {
            return 'web';
        }
        if ($version === null || preg_match('/^([0-9]+)\.([0-9]+)/', $version, $m) !== 1) {
            return 'unknown';
        }
        [$major, $minor] = [(int) $m[1], (int) $m[2]];
        if ($major < 8) {
            return 'unsupported';
        }
        return $major === 8 && $minor === 0 ? 'limited' : 'current';
    }
}

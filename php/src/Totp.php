<?php

declare(strict_types=1);

namespace FleetDispatch;

use OTPHP\TOTP as OtpHpTotp;

/**
 * 時間驗證碼（TOTP，RFC 6238：SHA-1、6 位數、30 秒；1.3.0，對應 core/src/totp.ts）。計算由套件 spomky-labs/otphp 處理
 * （php/vendor，已經一起提供，不需要執行 Composer）。
 */
final class Totp
{
    private const PERIOD = 30;

    private static function make(string $secret): OtpHpTotp
    {
        $autoload = dirname(__DIR__) . '/vendor/autoload.php';
        if (!class_exists(OtpHpTotp::class, false)) {
            if (!is_file($autoload)) {
                throw new SetupError('缺少 vendor 資料夾（兩步驟驗證需要）：請把下載檔案裡 php/ 的全部內容上傳到主機');
            }
            require_once $autoload;
        }
        $clock = new class () implements \Psr\Clock\ClockInterface {
            public function now(): \DateTimeImmutable
            {
                return new \DateTimeImmutable();
            }
        };
        return OtpHpTotp::createFromSecret($secret, $clock);
    }

    /** 新的密鑰（160 位元，Base32）。 */
    public static function newSecret(): string
    {
        self::make('A');
        return \ParagonIE\ConstantTime\Base32::encodeUpperUnpadded(random_bytes(20));
    }

    /** 帳號名稱裡的冒號是網址格式的分隔字元，換成空白。 */
    private static function plain(string $s): string
    {
        return trim((string) preg_replace('/[:\p{Cc}]/u', ' ', $s));
    }

    /** 驗證器 App 掃描的內容（otpauth://）。 */
    public static function uri(string $secret, string $label, string $serverName): string
    {
        $totp = self::make($secret);
        $issuer = self::plain($serverName);
        $name = self::plain($label);
        $totp->setIssuer($issuer !== '' ? $issuer : 'FleetDispatch');
        $totp->setLabel($name !== '' ? $name : '管理員');
        return $totp->getProvisioningUri();
    }

    /** 驗證碼符合時回傳它的時間區間（前後各容許一個，30 秒），否則 null。 */
    public static function step(string $secret, string $code, int $nowMs): ?int
    {
        $totp = self::make($secret);
        $step = intdiv($nowMs, self::PERIOD * 1000);
        $found = null;
        foreach ([0, -1, 1] as $delta) {
            if (hash_equals($totp->at(($step + $delta) * self::PERIOD), $code)) {
                $found ??= $step + $delta;
            }
        }
        return $found;
    }

    /** 使用者輸入的驗證碼：去掉空白；不是 6 位數時 null。 */
    public static function normalize(string $code): ?string
    {
        $v = (string) preg_replace('/\s/u', '', $code);
        return preg_match('/^[0-9]{6}\z/', $v) === 1 ? $v : null;
    }
}

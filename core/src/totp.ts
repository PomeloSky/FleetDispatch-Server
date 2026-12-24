// 管理員的兩步驟驗證（1.3.0，docs/two-step.md）：RFC 6238 的時間驗證碼（TOTP，SHA-1、6 位數、30 秒），計算由套件 otpauth 處理。
// 這個主機沒有使用者帳號，所以驗證器屬於整台主機：每位管理員登記自己的驗證器，任何一個都能通過。

import { randomCode } from './crypto.ts';
import { Secret, TOTP } from './vendor/otpauth.js';

const PERIOD_MS = 30 * 1000;
/** 登記之後要在這之內輸入第一組驗證碼，逾時要重新登記。 */
export const TOTP_PENDING_MS = 15 * 60 * 1000;
/** 通過驗證之後，這段時間內的敏感操作不用再輸入一次。 */
export const REAUTH_MS = 15 * 60 * 1000;
/** 驗證碼每 15 分鐘最多錯幾次（整台主機合計）；恢復碼的長度足以抵抗猜測，不受這個限制，但計入來源的失敗次數。 */
export const MAX_TOTP_FAILURES = 5;
export const MAX_AUTHENTICATORS = 10;
export const RECOVERY_CODES = 10;

export const newTotpSecret = (): string => new Secret({ size: 20 }).base32;

/** 帳號名稱裡的冒號是網址格式的分隔字元，換成空白。 */
const plain = (s: string): string => s.replace(/[:\p{Cc}]/gu, ' ').trim();

/** 驗證器 App 掃描的內容（otpauth://）。 */
export function totpUri(secret: string, label: string, serverName: string): string {
  return new TOTP({ issuer: plain(serverName) || 'FleetDispatch', label: plain(label) || '管理員', secret: Secret.fromBase32(secret) }).toString();
}

/** 驗證碼符合時回傳它的時間區間（前後各容許一個，30 秒），否則 null。 */
export function totpStep(secret: string, code: string, now: number): number | null {
  const delta = new TOTP({ secret: Secret.fromBase32(secret) }).validate({ token: code, timestamp: now, window: 1 });
  return delta === null ? null : Math.floor(now / PERIOD_MS) + delta;
}

/** 使用者輸入的驗證碼：去掉空白；不是 6 位數時 null。 */
export function normalizeTotp(code: string): string | null {
  const v = code.replace(/\s/g, '');
  return /^[0-9]{6}$/.test(v) ? v : null;
}

/** 一組恢復碼（顯示為 XXXXX-XXXXX，約 49 位元）。 */
export const newRecoveryCode = (): string => randomCode(10);

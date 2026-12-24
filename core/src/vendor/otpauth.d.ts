// 只宣告主機用到的部分；完整的型別見 npm 套件 otpauth。
export class Secret {
  constructor(options?: { buffer?: ArrayBufferLike; size?: number });
  static fromBase32(text: string): Secret;
  readonly base32: string;
}
export class TOTP {
  constructor(options: { issuer?: string; label?: string; algorithm?: string; digits?: number; period?: number; secret: Secret });
  /** 驗證碼符合時回傳與現在相差幾個時間區間，否則 null。 */
  validate(options: { token: string; timestamp?: number; window?: number }): number | null;
  toString(): string;
}

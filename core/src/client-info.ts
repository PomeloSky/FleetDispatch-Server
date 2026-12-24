// 用戶端版本與相容性（1.3.0，docs/protocol.md §7.9）。App 以 X-FleetDispatch-Client 標頭回報自己的版本；
// 舊版 App（8.1 以前）不送這個標頭，主機明確顯示「未知」，不從其他標頭猜測。

export const CLIENT_HEADER = 'X-FleetDispatch-Client';

export interface ClientInfo {
  /** `<版本>` 或 `<版本>+<build>`，例如 `8.2.0+21`。 */
  version: string;
  /** `<系統> <版本>`，例如 `ios 19.1`；沒有回報時 null。 */
  os: string | null;
}

/** `current` 完整支援、`limited` 可用但不使用版本與衝突、`unsupported` 比支援的版本舊、`unknown` 沒有回報、`web` 網頁管理。 */
export type Compatibility = 'current' | 'limited' | 'unsupported' | 'unknown' | 'web';

const FORMAT = /^app\/(\d{1,4}(?:\.\d{1,4}){1,3})(?:\+(\d{1,9}))?(?:; ?([a-z]{1,20})\/(\d{1,4}(?:\.\d{1,4}){0,3}))?$/;

/** 解析 `app/8.2.0+21; ios/19.1`；沒有標頭或格式不對時 null（格式不對不影響請求）。 */
export function parseClient(header: string | null): ClientInfo | null {
  const m = header === null || header.length > 100 ? null : FORMAT.exec(header.trim());
  if (!m) return null;
  return { version: m[1] + (m[2] === undefined ? '' : '+' + m[2]), os: m[3] === undefined ? null : `${m[3]} ${m[4]}` };
}

export function compatibility(platform: string, version: string | null): Compatibility {
  if (platform === 'web') return 'web';
  const m = version === null ? null : /^(\d+)\.(\d+)/.exec(version);
  if (!m) return 'unknown';
  const [major, minor] = [Number(m[1]), Number(m[2])];
  if (major < 8) return 'unsupported';
  return major === 8 && minor === 0 ? 'limited' : 'current';
}

import { createHash, randomBytes } from 'node:crypto';
import { networkInterfaces } from 'node:os';

/**
 * Per-terminal push tokens (migration 035). A terminal pushes to
 * `/api/v1/punches/push/hikvision/<token>`; the token identifies the terminal
 * (and so its tenant) and authenticates the push. 256 random bits, URL-safe;
 * only its SHA-256 is stored, so a database leak does not reveal push URLs.
 */
export const PUSH_PATH_PREFIX = '/api/v1/punches/push/hikvision/';

export function hashPushToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function generatePushToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashPushToken(token) };
}

/** Cheap shape check before any DB lookup (43 base64url chars). */
export function isPushTokenShaped(token: unknown): token is string {
  return typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token);
}

/**
 * Base URLs a terminal on the LAN can use to reach this API. DEVICE_PUSH_BASE_URL
 * (comma-separated, e.g. `http://192.168.1.10:4000`) wins; otherwise this
 * machine's non-internal IPv4 addresses on the API port are suggested.
 */
export function pushBaseUrls(
  env: Record<string, string | undefined> = process.env,
  nics: ReturnType<typeof networkInterfaces> = networkInterfaces(),
): string[] {
  const configured = (env['DEVICE_PUSH_BASE_URL'] ?? '')
    .split(',')
    .map((u) => u.trim().replace(/\/$/, ''))
    .filter((u) => /^https?:\/\/[^\s/]+$/i.test(u));
  if (configured.length > 0) return configured;
  const port = env['PORT'] || '4000';
  const ips = Object.values(nics)
    .flat()
    .filter((n): n is NonNullable<typeof n> => !!n && n.family === 'IPv4' && !n.internal)
    .map((n) => n.address);
  return [...new Set(ips)].map((ip) => `http://${ip}:${port}`);
}

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { ApiConfigSchema } from '@attendance/config';
import type { DeviceEntity } from '@attendance/database';

/**
 * Terminal (device) passwords at rest: AES-256-GCM, stored in
 * `devices.metadata.password` as `enc:v1:<base64(iv | tag | ciphertext)>`.
 *
 * - The key is derived (SHA-256) from DEVICE_CREDENTIALS_KEY; production refuses
 *   to boot with the dev default (packages/config, fail closed).
 * - Reads are backward compatible: a legacy plaintext value is returned as-is
 *   (until `devices:encrypt-credentials` converts it).
 * - A value that can't be decrypted (wrong key / tampered) reads as NO password,
 *   so the terminal is skipped — never tried with a default.
 * - API responses never carry the password, only `hasPassword`.
 */
const PREFIX = 'enc:v1:';

let cachedKey: Buffer | null = null;

/** The 32-byte key from DEVICE_CREDENTIALS_KEY (dev default outside production). */
export function deviceCredentialKey(): Buffer {
  if (!cachedKey) {
    const raw = ApiConfigSchema.shape.DEVICE_CREDENTIALS_KEY.parse(
      process.env['DEVICE_CREDENTIALS_KEY'],
    );
    cachedKey = createHash('sha256').update(raw, 'utf8').digest();
  }
  return cachedKey;
}

export function isEncryptedSecret(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(PREFIX);
}

export function encryptSecret(plain: string, key: Buffer = deviceCredentialKey()): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), ct]).toString('base64');
}

/** Plaintext for a stored value; legacy plaintext passes through; undecryptable → undefined. */
export function decryptSecret(
  stored: unknown,
  key: Buffer = deviceCredentialKey(),
): string | undefined {
  if (typeof stored !== 'string' || stored === '') return undefined;
  if (!isEncryptedSecret(stored)) return stored;
  try {
    const buf = Buffer.from(stored.slice(PREFIX.length), 'base64');
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    return undefined;
  }
}

/** Metadata with the password ENCRYPTED for storage (already-encrypted kept). */
export function sealDeviceMetadata(
  metadata: Record<string, unknown>,
  key?: Buffer,
): Record<string, unknown> {
  const pw = metadata['password'];
  if (typeof pw !== 'string' || pw === '' || isEncryptedSecret(pw)) return metadata;
  return { ...metadata, password: encryptSecret(pw, key) };
}

/** Metadata with the password DECRYPTED for talking to the terminal (in memory only). */
export function openDeviceMetadata(
  metadata: Record<string, unknown> | null | undefined,
  key?: Buffer,
): Record<string, unknown> {
  const meta = { ...(metadata ?? {}) };
  if ('password' in meta) {
    const pw = decryptSecret(meta['password'], key);
    if (pw === undefined) delete meta['password'];
    else meta['password'] = pw;
  }
  return meta;
}

/** Metadata safe to return to a client: no password, just whether one is set. */
export function redactDeviceMetadata(
  metadata: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  const { password, ...rest } = metadata ?? {};
  return { ...rest, hasPassword: typeof password === 'string' && password !== '' };
}

/**
 * A device row safe to return to a client: no password, no push-token hash —
 * only whether each is set.
 */
export function toPublicDevice<T extends { metadata?: unknown }>(
  device: T,
): Omit<T, 'push_token_hash'> & { hasPushToken: boolean } {
  const { push_token_hash, ...rest } = device as T & { push_token_hash?: string | null };
  return {
    ...(rest as Omit<T, 'push_token_hash'>),
    metadata: redactDeviceMetadata(device.metadata as Record<string, unknown> | null),
    hasPushToken: typeof push_token_hash === 'string' && push_token_hash !== '',
  };
}

/**
 * Stored terminal passwords that are encrypted but can NOT be decrypted with the
 * current key — the sign of a changed/lost DEVICE_CREDENTIALS_KEY. Pure: give it
 * the raw `metadata` values. Counts only, never the values.
 */
export function countUndecryptable(metadatas: unknown[], key?: Buffer): number {
  let n = 0;
  for (const m of metadatas) {
    const meta = (typeof m === 'string' ? safeJson(m) : m) as Record<string, unknown> | null;
    const pw = meta?.['password'];
    if (isEncryptedSecret(pw) && decryptSecret(pw, key) === undefined) n++;
  }
  return n;
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

/** What the device API returns. */
export type PublicDevice = ReturnType<typeof toPublicDevice<DeviceEntity>>;

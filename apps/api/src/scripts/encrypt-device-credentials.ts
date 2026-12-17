/**
 * One-off: encrypt terminal passwords still stored as plaintext in
 * devices.metadata.password (written before encryption at rest existed).
 *
 *   pnpm --filter @attendance/api devices:encrypt-credentials            # dry run
 *   pnpm --filter @attendance/api devices:encrypt-credentials -- --apply # write
 *
 * Uses DEVICE_CREDENTIALS_KEY (the same key the API uses — run it with the API's
 * environment). Idempotent: already-encrypted values are skipped. Prints counts
 * and device ids only, never a password. Each row is updated only if its
 * metadata is unchanged since it was read.
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- raw mysql2 rows */
import { loadAppConfig, loadDatabaseConfig } from '@attendance/config';
import { createLogger } from '@attendance/logging';
import { DatabaseClient } from '@attendance/database';
import {
  countUndecryptable,
  isEncryptedSecret,
  sealDeviceMetadata,
} from '../modules/devices/device-credentials.js';

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  loadAppConfig(); // loads .env + refuses insecure production config (fail closed)
  const logger = createLogger({ serviceName: 'encrypt-device-credentials', level: 'info' });
  const db = new DatabaseClient({ config: loadDatabaseConfig(), logger });
  try {
    const rows = await db.query<any[]>(
      `SELECT id, metadata FROM devices
        WHERE JSON_EXTRACT(metadata, '$.password') IS NOT NULL`,
    );
    let plaintext = 0;
    let updated = 0;
    for (const r of rows) {
      const meta: Record<string, unknown> =
        typeof r.metadata === 'string' ? JSON.parse(r.metadata) : (r.metadata ?? {});
      const pw = meta['password'];
      if (typeof pw !== 'string' || pw === '' || isEncryptedSecret(pw)) continue;
      plaintext++;
      if (!apply) continue;
      const res = await db.query<any>(
        `UPDATE devices SET metadata = ? WHERE id = ? AND JSON_EXTRACT(metadata, '$.password') = ?`,
        [JSON.stringify(sealDeviceMetadata(meta)), r.id, pw],
      );
      if (Number(res?.affectedRows ?? 0) === 1) {
        updated++;
        logger.info({ deviceId: r.id }, 'Encrypted stored terminal password');
      }
    }
    const undecryptable = countUndecryptable(rows.map((r) => r.metadata));
    if (undecryptable > 0) {
      logger.warn(
        { undecryptable },
        'Some encrypted terminal passwords do not decrypt with this DEVICE_CREDENTIALS_KEY.',
      );
    }
    logger.info(
      {
        withPassword: rows.length,
        plaintext,
        updated,
        undecryptable,
        mode: apply ? 'apply' : 'dry-run',
      },
      apply
        ? `Encrypted ${updated} plaintext terminal password(s).`
        : `${plaintext} plaintext terminal password(s) found. Re-run with --apply to encrypt.`,
    );
  } finally {
    await db.close();
  }
}

main().catch((err: unknown) => {
  // Message only — never dump rows (they may hold credentials).
  console.error(err instanceof Error ? err.message : 'encrypt-device-credentials failed');
  process.exit(1);
});

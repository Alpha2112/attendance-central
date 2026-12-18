import mysql from 'mysql2/promise';
import { loadDatabaseConfig, type DatabaseConfig } from '@attendance/config';

/**
 * Integration tests that write rows (migrations, seed, outbox events…) must
 * NEVER run against the application database: a live API/dispatcher may be
 * polling it, and test punches would reach real receivers. They use a dedicated
 * database instead — `TEST_DB_DATABASE`, default `attendance_test` — on the same
 * server/credentials. Provision it once with `pnpm db:test:setup`.
 */
export function resolveTestDatabaseConfig(
  source: Record<string, unknown> = process.env,
): DatabaseConfig {
  const base = loadDatabaseConfig(source);
  const name = String(source['TEST_DB_DATABASE'] ?? 'attendance_test').trim();
  if (!/_test$/i.test(name)) {
    throw new Error(
      `Refusing to run integration tests against "${name}": the test database name must end in "_test".`,
    );
  }
  if (name === base.DB_DATABASE) {
    throw new Error(
      `Refusing to run integration tests against the application database "${name}".`,
    );
  }
  return { ...base, DB_DATABASE: name };
}

/** True when the dedicated test database exists and accepts a connection. */
export async function isTestDatabaseAvailable(config: DatabaseConfig): Promise<boolean> {
  let conn: mysql.Connection | undefined;
  try {
    conn = await mysql.createConnection({
      host: config.DB_HOST,
      port: config.DB_PORT,
      user: config.DB_USERNAME,
      password: config.DB_PASSWORD,
      database: config.DB_DATABASE,
      connectTimeout: 3000,
    });
    await conn.query('SELECT 1');
    return true;
  } catch {
    return false;
  } finally {
    await conn?.end().catch(() => undefined);
  }
}

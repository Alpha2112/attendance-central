import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { LATEST_SCHEMA_MIGRATION } from '../schema-version.js';
import { DatabaseHealthIndicator } from '../health.js';
import type { DatabaseClient } from '../pool.js';

const MIGRATIONS = path.resolve(__dirname, '../migrations');

describe('schema version guard', () => {
  it('LATEST_SCHEMA_MIGRATION is the newest migration file (bump it with each migration)', () => {
    const files = fs
      .readdirSync(MIGRATIONS)
      .filter((f) => f.endsWith('.sql') && !f.includes('seed'))
      .sort();
    expect(LATEST_SCHEMA_MIGRATION).toBe(files[files.length - 1]);
  });

  it('checkSchema is up when the required migration is recorded', async () => {
    const query = vi.fn().mockResolvedValue([{ ok: 1 }]);
    const res = await new DatabaseHealthIndicator({
      query,
    } as unknown as DatabaseClient).checkSchema();
    expect(res).toEqual({ status: 'up', required: LATEST_SCHEMA_MIGRATION });
    expect(query).toHaveBeenCalledWith(expect.stringMatching(/FROM _schema_migrations/), [
      LATEST_SCHEMA_MIGRATION,
    ]);
  });

  it('checkSchema is down (with the fix) when the migration is missing', async () => {
    const query = vi.fn().mockResolvedValue([]);
    const res = await new DatabaseHealthIndicator({
      query,
    } as unknown as DatabaseClient).checkSchema();
    expect(res.status).toBe('down');
    expect(res.error).toMatch(/migrate:up/);
  });

  it('checkSchema is down when the lookup itself fails', async () => {
    const query = vi.fn().mockRejectedValue(new Error("Table '_schema_migrations' doesn't exist"));
    const res = await new DatabaseHealthIndicator({
      query,
    } as unknown as DatabaseClient).checkSchema();
    expect(res.status).toBe('down');
    expect(res.error).toMatch(/_schema_migrations/);
  });
});

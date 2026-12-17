import { describe, it, expect, vi } from 'vitest';
import type { PoolConnection } from 'mysql2/promise';
import { bindToConnection } from '../transaction.js';
import { DatabaseClient } from '../pool.js';

/**
 * bindToConnection lets repositories / entitlement checks run on the SAME
 * connection that holds a transaction lock, instead of borrowing further pool
 * connections (which could exhaust the pool under concurrent locked writes).
 */
describe('bindToConnection', () => {
  const fakeConn = () => {
    const query = vi.fn(async () => [[{ n: 1 }], [{ name: 'n' }]]);
    return { conn: { query } as unknown as PoolConnection, query };
  };

  it('runs queries on the bound connection and returns rows (not [rows, fields])', async () => {
    const { conn, query } = fakeConn();
    const client = bindToConnection(conn);
    expect(client).toBeInstanceOf(DatabaseClient);
    const rows = await client.query('SELECT ? AS n', [1]);
    expect(rows).toEqual([{ n: 1 }]);
    expect(query).toHaveBeenCalledWith('SELECT ? AS n', [1]);
  });

  it('ping uses the bound connection', async () => {
    const { conn, query } = fakeConn();
    await expect(bindToConnection(conn).ping()).resolves.toBe(true);
    expect(query).toHaveBeenCalledWith('SELECT 1');
  });

  it('exposes no pool, and close() never releases/ends the borrowed connection', async () => {
    const { conn } = fakeConn();
    const release = vi.fn();
    const end = vi.fn();
    Object.assign(conn, { release, end });
    const client = bindToConnection(conn);
    expect(() => client.getPool()).toThrow(/no pool/);
    await client.close();
    expect(release).not.toHaveBeenCalled();
    expect(end).not.toHaveBeenCalled();
  });
});

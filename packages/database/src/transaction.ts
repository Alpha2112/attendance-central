import {
  type Pool,
  type PoolConnection,
  type ResultSetHeader,
  type RowDataPacket,
} from 'mysql2/promise';
import { DatabaseClient } from './pool.js';
import { type DatabaseConfig } from '@attendance/config';

/**
 * A DatabaseClient whose queries all run on ONE already-acquired connection —
 * typically the connection of an open transaction. Repositories (which only
 * call `query`) can be constructed over it so their reads/writes join that
 * transaction instead of borrowing more connections from the pool.
 *
 * Why it matters: a request that holds a row lock (e.g. `SELECT … FOR UPDATE`)
 * on connection A and then runs its checks/insert through the pool needs a
 * SECOND connection while A is held. Under load, many such requests waiting on
 * the same lock can each hold a connection and starve the pool so the lock
 * holder can't get the one it needs. Binding everything to A removes that.
 */
class ConnectionBoundClient extends DatabaseClient {
  constructor(private readonly connection: PoolConnection) {
    // No pool is ever created: getPool() is overridden below.
    super({ config: {} as DatabaseConfig });
  }

  public override async query<T extends RowDataPacket[] | ResultSetHeader>(
    sql: string,
    params?: unknown[],
  ): Promise<T> {
    const [result] = await this.connection.query(sql, params);
    return result as T;
  }

  public override getPool(): Pool {
    throw new Error('A connection-bound client has no pool (it is bound to one connection).');
  }

  public override async ping(): Promise<boolean> {
    await this.connection.query('SELECT 1');
    return true;
  }

  /** The connection belongs to its transaction; releasing it is runInTransaction's job. */
  public override async close(): Promise<void> {}
}

/** Wraps a transaction's connection as a DatabaseClient (see ConnectionBoundClient). */
export function bindToConnection(connection: PoolConnection): DatabaseClient {
  return new ConnectionBoundClient(connection);
}

export async function runInTransaction<T>(
  dbClient: DatabaseClient,
  operation: (connection: PoolConnection) => Promise<T>,
): Promise<T> {
  const pool = dbClient.getPool();
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();
    const result = await operation(connection);
    await connection.commit();
    return result;
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      // Ignore rollback errors if connection was lost
    }
    throw error;
  } finally {
    connection.release();
  }
}

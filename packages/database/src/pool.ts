import mysql, {
  type Pool,
  type PoolOptions,
  type RowDataPacket,
  type ResultSetHeader,
} from 'mysql2/promise';
import { type DatabaseConfig } from '@attendance/config';
import { type AppLogger } from '@attendance/logging';

export interface DatabaseClientOptions {
  config: DatabaseConfig;
  logger?: AppLogger;
}

export class DatabaseClient {
  private pool: Pool | null = null;
  private readonly config: DatabaseConfig;
  private readonly logger?: AppLogger;

  constructor(options: DatabaseClientOptions) {
    this.config = options.config;
    this.logger = options.logger;
  }

  public getPool(): Pool {
    if (!this.pool) {
      const poolOptions: PoolOptions = {
        host: this.config.DB_HOST,
        port: this.config.DB_PORT,
        user: this.config.DB_USERNAME,
        password: this.config.DB_PASSWORD,
        database: this.config.DB_DATABASE,
        waitForConnections: true,
        connectionLimit: this.config.DB_CONNECTION_LIMIT,
        // DB-4: bound the acquire queue so a saturated pool fails fast instead of
        // queueing requests unboundedly (0 = unlimited / mysql2 default).
        queueLimit: this.config.DB_QUEUE_LIMIT,
        connectTimeout: this.config.DB_CONNECT_TIMEOUT_MS,
        maxIdle: 10,
        idleTimeout: 60000,
        enableKeepAlive: true,
        keepAliveInitialDelay: 0,
        // Time is UTC end to end, whatever timezone the host OS is set to:
        //  - the driver writes/reads JS Dates as UTC (not the host's local time);
        //  - each session's NOW()/CURRENT_TIMESTAMP is UTC (set below).
        // Terminal wall-clock readings are passed as plain strings and never
        // converted (see @attendance/contracts terminal-time).
        timezone: 'Z',
      };

      this.pool = mysql.createPool(poolOptions);
      // mysql2/promise exposes the callback pool's events; set the session zone on
      // every new physical connection so SQL-side clocks are UTC too.
      (this.pool as unknown as { pool: { on(e: string, cb: (c: unknown) => void): void } }).pool.on(
        'connection',
        (conn: unknown) => {
          (conn as { query(sql: string): void }).query("SET time_zone = '+00:00'");
        },
      );
      this.logger?.info(
        {
          host: this.config.DB_HOST,
          port: this.config.DB_PORT,
          database: this.config.DB_DATABASE,
        },
        'MySQL connection pool initialized',
      );
    }
    return this.pool;
  }

  public async query<T extends RowDataPacket[] | ResultSetHeader>(
    sql: string,
    params?: unknown[],
  ): Promise<T> {
    const pool = this.getPool();
    const [result] = await pool.query(sql, params);
    return result as T;
  }

  public async ping(): Promise<boolean> {
    try {
      const pool = this.getPool();
      await pool.query('SELECT 1');
      return true;
    } catch (error) {
      this.logger?.error({ error }, 'Database ping failed');
      return false;
    }
  }

  public async close(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
      this.logger?.info('MySQL connection pool closed');
    }
  }
}

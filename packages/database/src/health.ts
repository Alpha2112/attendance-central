import { type RowDataPacket } from 'mysql2/promise';
import { DatabaseClient } from './pool.js';
import { LATEST_SCHEMA_MIGRATION } from './schema-version.js';

export interface DatabaseHealthResult {
  status: 'up' | 'down';
  latencyMs?: number;
  error?: string;
}

export interface SchemaHealthResult {
  status: 'up' | 'down';
  /** The migration this build requires (see LATEST_SCHEMA_MIGRATION). */
  required: string;
  error?: string;
}

export class DatabaseHealthIndicator {
  constructor(private readonly client: DatabaseClient) {}

  public async checkHealth(): Promise<DatabaseHealthResult> {
    const start = Date.now();
    try {
      const isAlive = await this.client.ping();
      const latencyMs = Date.now() - start;

      if (isAlive) {
        return {
          status: 'up',
          latencyMs,
        };
      }

      return {
        status: 'down',
        latencyMs,
        error: 'Database ping returned false',
      };
    } catch (err: unknown) {
      const latencyMs = Date.now() - start;
      const errorMessage = err instanceof Error ? err.message : 'Unknown database health error';
      return {
        status: 'down',
        latencyMs,
        error: errorMessage,
      };
    }
  }

  /**
   * Is the database migrated at least to what this build needs? Reads only
   * `_schema_migrations` (no dependency on the migrations folder being shipped).
   */
  public async checkSchema(
    required: string = LATEST_SCHEMA_MIGRATION,
  ): Promise<SchemaHealthResult> {
    try {
      const rows = await this.client.query<RowDataPacket[]>(
        'SELECT 1 AS ok FROM _schema_migrations WHERE name = ? LIMIT 1',
        [required],
      );
      if (Array.isArray(rows) && rows.length > 0) return { status: 'up', required };
      return {
        status: 'down',
        required,
        error: `Database schema is behind this build: migration ${required} is not applied (run \`pnpm migrate:up\`).`,
      };
    } catch (err: unknown) {
      return {
        status: 'down',
        required,
        error: `Could not read _schema_migrations: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}

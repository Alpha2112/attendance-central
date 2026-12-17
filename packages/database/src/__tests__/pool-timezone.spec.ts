import { describe, it, expect, vi } from 'vitest';

/**
 * Time is UTC end to end regardless of the host OS timezone: the driver must
 * convert JS Dates as UTC, and every new session must run with time_zone UTC.
 */
const h = vi.hoisted(() => ({
  options: null as unknown,
  onConnection: null as null | ((c: unknown) => void),
}));

vi.mock('mysql2/promise', () => ({
  default: {
    createPool: (options: unknown) => {
      h.options = options;
      return {
        pool: {
          on: (event: string, cb: (c: unknown) => void) => {
            if (event === 'connection') h.onConnection = cb;
          },
        },
      };
    },
  },
}));

const { DatabaseClient } = await import('../pool.js');

describe('DatabaseClient pool — UTC everywhere', () => {
  it("uses the driver's UTC conversion and sets each session to UTC", () => {
    new DatabaseClient({
      config: {
        DB_HOST: 'h',
        DB_PORT: 3306,
        DB_USERNAME: 'u',
        DB_PASSWORD: 'p',
        DB_DATABASE: 'd',
        DB_CONNECTION_LIMIT: 5,
        DB_QUEUE_LIMIT: 0,
        DB_CONNECT_TIMEOUT_MS: 1000,
      } as never,
    }).getPool();
    expect((h.options as { timezone: string }).timezone).toBe('Z');
    const query = vi.fn();
    h.onConnection!({ query });
    expect(query).toHaveBeenCalledWith("SET time_zone = '+00:00'");
  });
});

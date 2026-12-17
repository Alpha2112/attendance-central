import { describe, it, expect } from 'vitest';
import { resolveTestDatabaseConfig } from './test-database.js';

describe('integration-test database guard', () => {
  it('defaults to attendance_test, never the app database', () => {
    const cfg = resolveTestDatabaseConfig({});
    expect(cfg.DB_DATABASE).toBe('attendance_test');
  });

  it('honours TEST_DB_DATABASE when it ends in _test', () => {
    expect(resolveTestDatabaseConfig({ TEST_DB_DATABASE: 'ci_test' }).DB_DATABASE).toBe('ci_test');
  });

  it('refuses a name that does not end in _test (e.g. the app DB)', () => {
    expect(() => resolveTestDatabaseConfig({ TEST_DB_DATABASE: 'attendance_db' })).toThrow(
      /must end in "_test"/,
    );
  });

  it('refuses when the test name equals the configured app database', () => {
    expect(() =>
      resolveTestDatabaseConfig({ DB_DATABASE: 'shared_test', TEST_DB_DATABASE: 'shared_test' }),
    ).toThrow(/application database/);
  });
});

/**
 * The newest migration this build's code depends on. The API's readiness probe
 * reports `schema: down` (→ 503 not-ready) until it is applied, so a deploy that
 * skipped `pnpm migrate:up` is caught before it serves traffic instead of
 * failing later with "Unknown column" errors. Migrations never run on startup.
 *
 * Bump this with every new migration — a unit test fails if it falls behind the
 * last file in src/migrations.
 */
export const LATEST_SCHEMA_MIGRATION = '042_security_permissions.sql';

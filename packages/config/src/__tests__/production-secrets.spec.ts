import { describe, it, expect } from 'vitest';
import { loadAppConfig, loadApiConfig, loadDatabaseConfig } from '../env-loader.js';
import { INSECURE_JWT_SECRET_DEFAULT } from '../schemas/api.schema.js';
import { INSECURE_DB_PASSWORD_DEFAULT } from '../schemas/database.schema.js';

/**
 * Fail-closed secret enforcement (audit P0/P1). In production the app must refuse
 * to boot with the known-insecure default JWT_SECRET / DB_PASSWORD; in dev/test
 * the defaults are allowed so local setup stays frictionless.
 */
describe('production secret enforcement (fail closed)', () => {
  const strong = {
    JWT_SECRET: 'a-strong-unique-production-jwt-secret-value',
    DB_PASSWORD: 'a-strong-unique-production-db-password',
    CORS_ORIGIN: 'https://app.example.com',
    DEVICE_CREDENTIALS_KEY: 'a-strong-unique-production-device-credentials-key',
    PROXY_SHARED_SECRET: 'a-strong-unique-production-proxy-shared-secret',
    MFA_ENCRYPTION_KEY: 'a-strong-unique-production-mfa-encryption-key',
  };

  it('loadAppConfig THROWS in production when JWT_SECRET is the insecure default', () => {
    expect(() =>
      loadAppConfig({
        NODE_ENV: 'production',
        DB_PASSWORD: strong.DB_PASSWORD,
        CORS_ORIGIN: strong.CORS_ORIGIN,
        DEVICE_CREDENTIALS_KEY: strong.DEVICE_CREDENTIALS_KEY,
      }),
    ).toThrow(/JWT_SECRET/);
  });

  it('loadAppConfig THROWS in production when DB_PASSWORD is the insecure default', () => {
    expect(() =>
      loadAppConfig({
        NODE_ENV: 'production',
        JWT_SECRET: strong.JWT_SECRET,
        CORS_ORIGIN: strong.CORS_ORIGIN,
      }),
    ).toThrow(/DB_PASSWORD/);
  });

  it('loadAppConfig THROWS in production when CORS_ORIGIN is a wildcard', () => {
    expect(() =>
      loadAppConfig({
        NODE_ENV: 'production',
        JWT_SECRET: strong.JWT_SECRET,
        DB_PASSWORD: strong.DB_PASSWORD,
        CORS_ORIGIN: 'https://ok.example.com,*',
      }),
    ).toThrow(/CORS_ORIGIN/);
  });

  it('loadAppConfig names every insecure item in one error', () => {
    expect(() => loadAppConfig({ NODE_ENV: 'production' })).toThrow(
      /JWT_SECRET.*DB_PASSWORD.*CORS_ORIGIN/,
    );
  });

  it('loadAppConfig SUCCEEDS in production when all secrets are strong', () => {
    const cfg = loadAppConfig({ NODE_ENV: 'production', ...strong });
    expect(cfg.NODE_ENV).toBe('production');
    expect(cfg.JWT_SECRET).toBe(strong.JWT_SECRET);
  });

  it('allows insecure dev defaults in non-production', () => {
    const cfg = loadAppConfig({ NODE_ENV: 'development' });
    expect(cfg.JWT_SECRET).toBe(INSECURE_JWT_SECRET_DEFAULT);
    expect(cfg.DB_PASSWORD).toBe(INSECURE_DB_PASSWORD_DEFAULT);
  });

  it('per-domain loaders also fail closed in production', () => {
    expect(() => loadApiConfig({ NODE_ENV: 'production' })).toThrow(/JWT_SECRET/);
    // DatabaseConfig has no NODE_ENV field; it is read from the source.
    expect(() => loadDatabaseConfig({ NODE_ENV: 'production' })).toThrow(/DB_PASSWORD/);
  });

  it('loadAppConfig THROWS in production when DEVICE_CREDENTIALS_KEY is the insecure default', () => {
    const { DEVICE_CREDENTIALS_KEY: _omit, ...rest } = strong;
    void _omit;
    expect(() => loadAppConfig({ NODE_ENV: 'production', ...rest })).toThrow(
      /DEVICE_CREDENTIALS_KEY \(insecure default\)/,
    );
  });

  it('loadAppConfig THROWS in production when DEVICE_CREDENTIALS_KEY is too short', () => {
    expect(() =>
      loadAppConfig({ NODE_ENV: 'production', ...strong, DEVICE_CREDENTIALS_KEY: 'short' }),
    ).toThrow(/DEVICE_CREDENTIALS_KEY \(must be at least 32/);
  });

  it('the dev default DEVICE_CREDENTIALS_KEY is allowed outside production', () => {
    expect(() => loadAppConfig({ NODE_ENV: 'development' })).not.toThrow();
  });

  for (const name of ['PROXY_SHARED_SECRET', 'MFA_ENCRYPTION_KEY'] as const) {
    it(`loadAppConfig THROWS in production when ${name} is missing or short`, () => {
      const { [name]: _omit, ...rest } = strong;
      expect(() => loadAppConfig({ NODE_ENV: 'production', ...rest })).toThrow(
        new RegExp(`${name} \\(insecure default\\)`),
      );
      expect(() => loadAppConfig({ NODE_ENV: 'production', ...strong, [name]: 'short' })).toThrow(
        new RegExp(`${name} \\(must be at least 32`),
      );
    });
  }

  it('production refuses to switch off platform two-step verification', () => {
    expect(() =>
      loadAppConfig({ NODE_ENV: 'production', ...strong, PLATFORM_MFA_REQUIRED: 'false' }),
    ).toThrow(/PLATFORM_MFA_REQUIRED=false/);
    // Unset is accepted in production (the API always enforces it there).
    expect(() => loadAppConfig({ NODE_ENV: 'production', ...strong })).not.toThrow();
  });

  it('two-step verification can be switched off outside production only', () => {
    expect(
      loadAppConfig({ NODE_ENV: 'development', PLATFORM_MFA_REQUIRED: 'false' })
        .PLATFORM_MFA_REQUIRED,
    ).toBe(false);
    expect(
      loadAppConfig({ NODE_ENV: 'development', PLATFORM_MFA_REQUIRED: 'true' })
        .PLATFORM_MFA_REQUIRED,
    ).toBe(true);
    expect(loadAppConfig({ NODE_ENV: 'development' }).PLATFORM_MFA_REQUIRED).toBe(false);
  });
});

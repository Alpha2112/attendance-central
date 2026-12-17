import { describe, it, expect } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { zodBody, zodQuery, ZodValidationPipe } from '../modules/common/zod-validation.pipe.js';
import {
  LoginSchema,
  ChangePasswordSchema,
  HandoffExchangeSchema,
  HandoffSchema,
} from '../modules/auth/dto/auth.schema.js';
import { UpdateSettingsSchema } from '../modules/platform/dto/platform.schema.js';
import { GenerateCodeSchema } from '../modules/activation-codes/dto/activation-codes.schema.js';
import { RedeliverSchema } from '../modules/recovery/dto/recovery.schema.js';
import {
  CreateIntegrationSchema,
  UpdateIntegrationSchema,
} from '../modules/integrations/dto/integration.schema.js';
import { CreateDeviceSchema, UpdateDeviceSchema } from '../modules/devices/dto/device.schema.js';
import {
  CreateMappingSchema,
  BulkValidateSchema,
  BulkImportSchema,
  MAX_BULK_IMPORT_ROWS,
} from '../modules/mappings/dto/mapping.schema.js';
import {
  PlanSchema,
  AssignSubscriptionSchema,
  ExtendSubscriptionSchema,
} from '../modules/plans/dto/plans.schema.js';
import { PunchQuerySchema } from '../modules/punches/dto/punches.schema.js';
import { AnalyticsQuerySchema, AuditQuerySchema } from '../modules/platform/dto/platform.schema.js';

/** SEC-8: the shared zod request-validation pipe + the auth schemas it enforces. */
describe('ZodValidationPipe', () => {
  it('returns the parsed value for valid input', () => {
    const pipe = zodBody(LoginSchema);
    expect(pipe.transform({ email: 'a@b.com', password: 'secret' })).toEqual({
      email: 'a@b.com',
      password: 'secret',
    });
  });

  it('throws BadRequestException with field detail on invalid input', () => {
    const pipe = zodBody(LoginSchema);
    expect(() => pipe.transform({ email: 'not-an-email', password: 'x' })).toThrow(
      BadRequestException,
    );
    expect(() => pipe.transform({ email: 'not-an-email', password: 'x' })).toThrow(/email/i);
  });

  it('rejects a missing required field', () => {
    expect(() => zodBody(LoginSchema).transform({ email: 'a@b.com' })).toThrow(/password/i);
  });

  it('rejects unknown keys (schemas are .strict())', () => {
    expect(() =>
      zodBody(LoginSchema).transform({ email: 'a@b.com', password: 'x', role: 'admin' }),
    ).toThrow(BadRequestException);
  });

  it('enforces the change-password policy (newPassword min length)', () => {
    const pipe = zodBody(ChangePasswordSchema);
    expect(() => pipe.transform({ currentPassword: 'old', newPassword: 'short' })).toThrow(
      /newPassword/i,
    );
    expect(pipe.transform({ currentPassword: 'old', newPassword: 'long-enough-1' })).toEqual({
      currentPassword: 'old',
      newPassword: 'long-enough-1',
    });
  });

  it('requires a non-empty handoff ticket', () => {
    expect(() => zodBody(HandoffExchangeSchema).transform({ ticket: '' })).toThrow(/ticket/i);
    expect(zodBody(HandoffExchangeSchema).transform({ ticket: 'abc' })).toEqual({ ticket: 'abc' });
  });

  it('is constructable directly as a pipe class', () => {
    expect(new ZodValidationPipe(HandoffExchangeSchema).transform({ ticket: 'x' })).toEqual({
      ticket: 'x',
    });
  });
});

describe('Integration schemas (tenant-write tier, lenient)', () => {
  it('accepts the guided wizard create (name only, no endpoint)', () => {
    const out = zodBody(CreateIntegrationSchema).transform({ name: 'My HRMS' });
    expect(out.name).toBe('My HRMS');
    expect(out.endpointUrl).toBeUndefined();
  });

  it('requires a non-empty name on create', () => {
    expect(() => zodBody(CreateIntegrationSchema).transform({ endpointUrl: 'http://x' })).toThrow(
      /name/i,
    );
  });

  it('rejects an unknown signing mode but allows the valid enum', () => {
    expect(() =>
      zodBody(CreateIntegrationSchema).transform({ name: 'x', authType: 'GARBAGE' }),
    ).toThrow(/authType/i);
    expect(
      zodBody(CreateIntegrationSchema).transform({ name: 'x', authType: 'ED25519' }).authType,
    ).toBe('ED25519');
  });

  it('coerces numeric fields and strips unknown keys', () => {
    const out = zodBody(CreateIntegrationSchema).transform({
      name: 'x',
      retryLimit: '5',
      bogus: 'nope',
    } as Record<string, unknown>);
    expect(out.retryLimit).toBe(5);
    expect('bogus' in out).toBe(false);
  });

  it('accepts the exact guided-wizard create body (status PENDING until activation)', () => {
    const out = zodBody(CreateIntegrationSchema).transform({
      name: 'My HRMS',
      authType: 'ED25519',
      endpointUrl: '',
      status: 'PENDING',
      setupStatus: 'AWAITING_RECEIVER_REGISTRATION',
    });
    expect(out.status).toBe('PENDING');
    expect(out.setupStatus).toBe('AWAITING_RECEIVER_REGISTRATION');
  });

  it('update accepts PENDING (detail-page status picker) but still rejects unknown statuses', () => {
    expect(zodBody(UpdateIntegrationSchema).transform({ status: 'PENDING' }).status).toBe(
      'PENDING',
    );
    expect(() => zodBody(UpdateIntegrationSchema).transform({ status: 'BOGUS' })).toThrow(
      /status/i,
    );
    expect(() =>
      zodBody(CreateIntegrationSchema).transform({ name: 'x', status: 'BOGUS' }),
    ).toThrow(/status/i);
  });

  it('update accepts an empty body (all optional) and a partial change', () => {
    expect(zodBody(UpdateIntegrationSchema).transform({})).toEqual({});
    expect(zodBody(UpdateIntegrationSchema).transform({ status: 'DISABLED' }).status).toBe(
      'DISABLED',
    );
  });
});

describe('Device schemas (tenant-write tier)', () => {
  it('accepts a minimal device and uppercases the vendor (case-insensitive)', () => {
    const out = zodBody(CreateDeviceSchema).transform({
      deviceCode: 'DEV-1',
      name: 'HQ Term',
      vendor: 'hikvision',
    });
    expect(out.vendor).toBe('HIKVISION');
  });

  it('requires deviceCode, name, and vendor on create', () => {
    expect(() => zodBody(CreateDeviceSchema).transform({ name: 'x', vendor: 'HIKVISION' })).toThrow(
      /deviceCode/i,
    );
    expect(() => zodBody(CreateDeviceSchema).transform({ deviceCode: 'd', name: 'x' })).toThrow(
      /vendor/i,
    );
  });

  it('rejects an unknown vendor', () => {
    expect(() =>
      zodBody(CreateDeviceSchema).transform({ deviceCode: 'd', name: 'x', vendor: 'NOKIA' }),
    ).toThrow(/vendor/i);
  });

  it('coerces port and keeps useHttps strictly boolean', () => {
    const out = zodBody(CreateDeviceSchema).transform({
      deviceCode: 'd',
      name: 'x',
      vendor: 'SUPREMA',
      port: '51211',
      useHttps: false,
    });
    expect(out.port).toBe(51211);
    expect(out.useHttps).toBe(false);
    // a non-boolean useHttps is rejected (no silent coercion of "false").
    expect(() =>
      zodBody(CreateDeviceSchema).transform({
        deviceCode: 'd',
        name: 'x',
        vendor: 'SUPREMA',
        useHttps: 'false',
      } as Record<string, unknown>),
    ).toThrow(/useHttps/i);
  });

  it('update accepts an empty body', () => {
    expect(zodBody(UpdateDeviceSchema).transform({})).toEqual({});
  });
});

describe('Mapping schemas (tenant-write tier)', () => {
  it('requires externalEmployeeId + vendorUserId on create', () => {
    expect(() => zodBody(CreateMappingSchema).transform({ vendorUserId: '1001' })).toThrow(
      /externalEmployeeId/i,
    );
    expect(() => zodBody(CreateMappingSchema).transform({ externalEmployeeId: 'EMP-1' })).toThrow(
      /vendorUserId/i,
    );
  });

  it('coerces deviceId and validates the status enum', () => {
    const out = zodBody(CreateMappingSchema).transform({
      externalEmployeeId: 'EMP-1',
      vendorUserId: '1001',
      deviceId: '57',
      status: 'ACTIVE',
    });
    expect(out.deviceId).toBe(57);
    expect(() =>
      zodBody(CreateMappingSchema).transform({
        externalEmployeeId: 'EMP-1',
        vendorUserId: '1001',
        status: 'PAUSED',
      }),
    ).toThrow(/status/i);
  });

  it('bulk: validates only the envelope (rows must be an array of objects)', () => {
    // Per-row content is NOT rejected here — the service reports row-level issues.
    const ok = zodBody(BulkValidateSchema).transform({
      rows: [{ anything: 1 }, {}],
      defaults: { status: 'ACTIVE' },
    });
    expect(ok.rows).toHaveLength(2);
    // An empty batch is a valid (no-op) request.
    expect(zodBody(BulkValidateSchema).transform({ rows: [] }).rows).toEqual([]);
    // A non-array `rows` (or missing) is rejected before it can crash the service.
    expect(() =>
      zodBody(BulkValidateSchema).transform({ rows: 'oops' } as Record<string, unknown>),
    ).toThrow(/rows/i);
    expect(() => zodBody(BulkValidateSchema).transform({})).toThrow(/rows/i);
  });

  it('bulk: enforces the row-count cap (DoS guard) on validate AND import', () => {
    const atCap = Array.from({ length: MAX_BULK_IMPORT_ROWS }, () => ({ x: 1 }));
    // Exactly at the cap is still accepted.
    expect(zodBody(BulkValidateSchema).transform({ rows: atCap }).rows).toHaveLength(
      MAX_BULK_IMPORT_ROWS,
    );
    // One row over the cap is rejected on both bulk endpoints.
    const overCap = atCap.concat([{ x: 1 }]);
    expect(() => zodBody(BulkValidateSchema).transform({ rows: overCap })).toThrow(/rows/i);
    expect(() => zodBody(BulkImportSchema).transform({ rows: overCap })).toThrow(/limit/i);
  });
});

describe('Query schemas (SEC-8 query tier, lenient)', () => {
  it('punches: coerces limit/deviceId, strips unknown, turns bad limit into a 400', () => {
    const out = zodQuery(PunchQuerySchema).transform({
      employeeId: 'EMP-1',
      deviceId: '57',
      limit: '25',
      bogus: 'x',
    } as Record<string, unknown>);
    expect(out.deviceId).toBe(57);
    expect(out.limit).toBe(25);
    expect('bogus' in out).toBe(false);
    // An empty query is valid (service applies defaults).
    expect(zodQuery(PunchQuerySchema).transform({})).toEqual({});
    // A non-numeric / negative limit is a clean 400, not a downstream 500.
    expect(() => zodQuery(PunchQuerySchema).transform({ limit: 'abc' })).toThrow(
      BadRequestException,
    );
    expect(() => zodQuery(PunchQuerySchema).transform({ limit: '-5' })).toThrow(/limit/i);
  });

  it('platform analytics: dates stay lenient strings, unknown keys stripped', () => {
    const out = zodQuery(AnalyticsQuerySchema).transform({
      from: '2026-01-01',
      to: 'whatever',
      junk: 1,
    } as Record<string, unknown>);
    expect(out.from).toBe('2026-01-01');
    expect(out.to).toBe('whatever'); // service guards the format; we don't reject it
    expect('junk' in out).toBe(false);
  });

  it('platform audit: sort enum validated, page/pageSize coerced', () => {
    const out = zodQuery(AuditQuerySchema).transform({
      search: 'x',
      sort: 'asc',
      page: '2',
      pageSize: '50',
    });
    expect(out.page).toBe(2);
    expect(out.pageSize).toBe(50);
    expect(out.sort).toBe('asc');
    expect(() => zodQuery(AuditQuerySchema).transform({ sort: 'sideways' })).toThrow(/sort/i);
  });
});

describe('Plans / subscriptions schemas (admin tenant-write tier)', () => {
  it('coerces numeric plan fields and validates feature/vendor shapes', () => {
    const out = zodBody(PlanSchema).transform({
      code: 'pro',
      priceMonthly: '49.99',
      maxUsers: '10',
      isPublic: true,
      features: { webhooks: true },
    });
    expect(out.priceMonthly).toBe(49.99);
    expect(out.maxUsers).toBe(10);
    expect(() => zodBody(PlanSchema).transform({ features: { webhooks: 'yes' } })).toThrow(
      /features/i,
    );
  });

  it('assign: validates billingCycle enum + nested overrides', () => {
    expect(() =>
      zodBody(AssignSubscriptionSchema).transform({ planId: 2, billingCycle: 'WEEKLY' }),
    ).toThrow(/billingCycle/i);
    const out = zodBody(AssignSubscriptionSchema).transform({
      planId: '2',
      billingCycle: 'ANNUAL',
      overrides: { maxDevices: '5' },
    });
    expect(out.planId).toBe(2);
    expect(out.overrides?.maxDevices).toBe(5);
  });

  it('extend: days must be a positive integer when provided', () => {
    expect(zodBody(ExtendSubscriptionSchema).transform({ days: '30' }).days).toBe(30);
    expect(() => zodBody(ExtendSubscriptionSchema).transform({ days: -5 })).toThrow(/days/i);
    expect(zodBody(ExtendSubscriptionSchema).transform({})).toEqual({}); // omitted → service default
  });
});

describe('Coverage-sweep schemas (Group C)', () => {
  it('handoff: tolerates an empty/absent body (optional body → {})', () => {
    expect(zodBody(HandoffSchema).transform(undefined)).toEqual({});
    expect(zodBody(HandoffSchema).transform(null)).toEqual({});
    expect(zodBody(HandoffSchema).transform({ target: { type: 'workspace' } })).toEqual({
      target: { type: 'workspace' },
    });
  });

  it('platform updateSettings: requires the settings map', () => {
    expect(() => zodBody(UpdateSettingsSchema).transform({})).toThrow(/settings/i);
    expect(zodBody(UpdateSettingsSchema).transform({ settings: { a: 1 } }).settings).toEqual({
      a: 1,
    });
  });

  it('activation generate: enum + numeric coercion', () => {
    const out = zodBody(GenerateCodeSchema).transform({ planId: '3', billingCycle: 'MONTHLY' });
    expect(out.planId).toBe(3);
    expect(() => zodBody(GenerateCodeSchema).transform({ billingCycle: 'DAILY' })).toThrow(
      /billingCycle/i,
    );
  });

  it('recovery redeliver: eventIds must be a string array when present', () => {
    expect(
      zodBody(RedeliverSchema).transform({ eventIds: ['e1', 'e2'], integrationId: '5' }),
    ).toEqual({ eventIds: ['e1', 'e2'], integrationId: 5 });
    expect(() =>
      zodBody(RedeliverSchema).transform({ eventIds: 'nope' } as Record<string, unknown>),
    ).toThrow(/eventIds/i);
  });

  it('RedeliverSchema caps one resend at 500 event ids', () => {
    const ok = Array.from({ length: 500 }, (_, i) => `e${i}`);
    expect(zodBody(RedeliverSchema).transform({ eventIds: ok, integrationId: 1 })).toBeTruthy();
    expect(() =>
      zodBody(RedeliverSchema).transform({ eventIds: [...ok, 'e500'], integrationId: 1 }),
    ).toThrow(/eventIds/i);
  });
});

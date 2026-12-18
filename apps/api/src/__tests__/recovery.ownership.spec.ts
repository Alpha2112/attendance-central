/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi } from 'vitest';
import { RecoveryService } from '../modules/recovery/recovery.service.js';

/**
 * Recovery can resend a punch that was never attempted (no delivery row yet),
 * and ownership is still enforced: the event's organization must belong to the
 * caller's tenant, otherwise it is "not found".
 */
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;
const planOk = { featureViolation: async () => null } as never;
const TENANT = { userId: 1, organizationId: 21, tenantId: 11, scope: 'TENANT' as const };

const svcWith = (query: ReturnType<typeof vi.fn>): any =>
  new RecoveryService({ query } as never, logger, planOk);

describe('RecoveryService event ownership', () => {
  it('a never-attempted event owned through its organization can be resent', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce([]) // no delivery attempt yet
      .mockResolvedValueOnce([{ 1: 1 }]); // outbox event's org belongs to tenant 11
    const svc = svcWith(query);
    expect(await svc.eventOwnedByTenant('evt-1', TENANT)).toBe(true);
    const [sql, params] = query.mock.calls[1]!;
    expect(String(sql)).toMatch(/FROM outbox_events o JOIN organizations org/);
    expect(String(sql)).toMatch(/org\.tenant_id/);
    expect(params).toEqual(['evt-1', 11]);
  });

  it('another tenant’s never-attempted event stays "not found"', async () => {
    const query = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    expect(await svcWith(query).eventOwnedByTenant('evt-x', TENANT)).toBe(false);
  });

  it('an event with a delivery attempt in the tenant is owned without the fallback', async () => {
    const query = vi.fn().mockResolvedValueOnce([{ 1: 1 }]);
    expect(await svcWith(query).eventOwnedByTenant('evt-2', TENANT)).toBe(true);
    expect(query).toHaveBeenCalledTimes(1);
  });
});

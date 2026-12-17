import { describe, it, expect, vi } from 'vitest';
import type { ExecutionContext } from '@nestjs/common';
import { RateLimitGuard, type RateLimitOptions } from '../modules/common/rate-limit.guard.js';

/**
 * RateLimitGuard (audit SEC-7): per-IP, per-route sliding-window limiter now
 * applied to the public auth endpoints (login / handoff-exchange / change-password)
 * and the unauthenticated Hikvision push ingestion endpoint.
 */
function ctx(ip: string): ExecutionContext {
  const handler = function login() {};
  class AuthController {}
  return {
    getHandler: () => handler,
    getClass: () => AuthController,
    switchToHttp: () => ({ getRequest: () => ({ ip }) }),
  } as unknown as ExecutionContext;
}

function guardWith(opts: RateLimitOptions | undefined) {
  const reflector = { getAllAndOverride: vi.fn().mockReturnValue(opts) };
  return new RateLimitGuard(reflector as never);
}

describe('RateLimitGuard', () => {
  it('allows up to the limit, then throws 429', () => {
    const guard = guardWith({ limit: 3, windowMs: 60_000 });
    const c = ctx('1.1.1.1');
    expect(guard.canActivate(c)).toBe(true);
    expect(guard.canActivate(c)).toBe(true);
    expect(guard.canActivate(c)).toBe(true);
    expect(() => guard.canActivate(c)).toThrow(/too many/i);
  });

  it('counts each client IP independently', () => {
    const guard = guardWith({ limit: 1, windowMs: 60_000 });
    expect(guard.canActivate(ctx('2.2.2.2'))).toBe(true);
    expect(() => guard.canActivate(ctx('2.2.2.2'))).toThrow();
    // A different IP is unaffected by the first IP's exhausted window.
    expect(guard.canActivate(ctx('3.3.3.3'))).toBe(true);
  });

  it('frees the window as time passes (older hits expire)', () => {
    const guard = guardWith({ limit: 2, windowMs: 1000 });
    const c = ctx('4.4.4.4');
    const now = 1_000_000;
    const spy = vi.spyOn(Date, 'now');
    spy.mockReturnValue(now);
    expect(guard.canActivate(c)).toBe(true);
    expect(guard.canActivate(c)).toBe(true);
    expect(() => guard.canActivate(c)).toThrow();
    // Advance past the window: earlier hits fall out, so requests are allowed again.
    spy.mockReturnValue(now + 1500);
    expect(guard.canActivate(c)).toBe(true);
    spy.mockRestore();
  });

  it('is a no-op on routes without @RateLimit metadata', () => {
    const guard = guardWith(undefined);
    const c = ctx('5.5.5.5');
    for (let i = 0; i < 100; i++) expect(guard.canActivate(c)).toBe(true);
  });
});

import { clientIpOf } from '../../common/proxy-context.js';
import {
  Injectable,
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  SetMetadata,
  Inject,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

export interface RateLimitOptions {
  limit: number;
  windowMs: number;
}

export const RATE_LIMIT_KEY = 'rateLimit';

/**
 * Per-route, per-client rate limit for sensitive public endpoints (registration,
 * forgot-password, resend). Lightweight in-memory sliding window — no external
 * dependency. Keyed by client IP + handler. For multi-instance deployments this
 * should move to Redis, but it meaningfully blunts abuse on a single node.
 */
export const RateLimit = (limit: number, windowMs: number) =>
  SetMetadata(RATE_LIMIT_KEY, { limit, windowMs } satisfies RateLimitOptions);

@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly hits = new Map<string, number[]>();

  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  public canActivate(context: ExecutionContext): boolean {
    const opts = this.reflector.getAllAndOverride<RateLimitOptions | undefined>(RATE_LIMIT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!opts) return true;

    const req = context
      .switchToHttp()
      .getRequest<{ ip?: string; url?: string; headers?: Record<string, string | string[] | undefined> }>();
    // Per browser, not per proxy: behind the dashboard proxy every request has
    // the proxy's socket IP, so use the verified client IP it signs for us.
    const ip = clientIpOf(req) || 'unknown';
    const key = `${ip}:${context.getClass().name}.${context.getHandler().name}`;
    const now = Date.now();
    const windowStart = now - opts.windowMs;

    const recent = (this.hits.get(key) ?? []).filter((t) => t > windowStart);
    if (recent.length >= opts.limit) {
      throw new HttpException(
        {
          message: 'Too many requests — please wait a moment and try again.',
          error: 'TOO_MANY_REQUESTS',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    recent.push(now);
    this.hits.set(key, recent);

    // Opportunistic cleanup so the map does not grow unbounded.
    if (this.hits.size > 5000) {
      for (const [k, v] of this.hits) {
        const live = v.filter((t) => t > windowStart);
        if (live.length === 0) this.hits.delete(k);
        else this.hits.set(k, live);
      }
    }
    return true;
  }
}

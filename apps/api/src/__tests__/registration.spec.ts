import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { RegistrationService } from '../modules/registration/registration.service.js';
import { RegisterSchema } from '../modules/registration/dto/registration.schema.js';

/**
 * Public self-serve registration: the platform switch, the profile fields the
 * admin "Provision Tenant" form also collects, time-zone validation, duplicate
 * email / workspace protection (incl. the concurrent-signup race) and rollback.
 */

type Row = Record<string, unknown>;

function harness(opts: {
  registrationSetting?: string | null;
  existingEmail?: boolean;
  takenSubdomains?: string[];
  failOn?: (sql: string) => unknown;
}) {
  const txSql: Array<{ sql: string; params: unknown[] }> = [];
  const state = { committed: false, rolledBack: false };

  const conn = {
    beginTransaction: vi.fn(async () => undefined),
    commit: vi.fn(async () => {
      state.committed = true;
    }),
    rollback: vi.fn(async () => {
      state.rolledBack = true;
    }),
    release: vi.fn(),
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      txSql.push({ sql, params });
      const failure = opts.failOn?.(sql);
      if (failure) throw failure;
      if (sql.startsWith('SELECT id FROM tenants WHERE subdomain')) {
        return [(opts.takenSubdomains ?? []).includes(String(params[0])) ? [{ id: 9 }] : []];
      }
      if (sql.startsWith('SELECT id FROM roles')) return [[{ id: 3 }]];
      if (sql.startsWith('SELECT id FROM')) return [[]];
      if (sql.startsWith('INSERT INTO tenants')) return [{ insertId: 41 }];
      if (sql.startsWith('INSERT INTO organizations')) return [{ insertId: 52 }];
      if (sql.startsWith('INSERT INTO users')) return [{ insertId: 63 }];
      return [{ affectedRows: 1 }];
    }),
  };

  const db = {
    getPool: () => ({ getConnection: async () => conn }),
    query: vi.fn(async (sql: string): Promise<Row[]> => {
      if (sql.includes('FROM platform_settings')) {
        return opts.registrationSetting === null
          ? []
          : [{ value: opts.registrationSetting ?? 'true' }];
      }
      if (sql.includes('FROM users WHERE email')) {
        return opts.existingEmail ? [{ id: 1, email: 'taken@acme.test' }] : [];
      }
      return [];
    }),
  };

  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  const tokens = { issue: vi.fn(async () => 'tok') };
  const mailer = {
    url: (p: string) => `http://auth.test${p}`,
    buildVerification: () => ({ subject: 's', text: 't', html: 'h' }),
    send: vi.fn(async () => undefined),
  };
  const subdomains = {
    validate: (v: string) => {
      const n = v.trim().toLowerCase();
      if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(n)) {
        throw new BadRequestException('Invalid workspace address.');
      }
      return n;
    },
    slugify: (v: string) =>
      v
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, ''),
    isReserved: (v: string) => v === 'admin',
  };

  const svc = new RegistrationService(
    db as never,
    logger as never,
    tokens as never,
    mailer as never,
    subdomains as never,
  );
  return { svc, txSql, state, mailer, tokens };
}

const base = {
  organizationName: 'Demo Attendance Co',
  adminEmail: 'owner@demo.test',
  adminFullName: 'Dana Owner',
  password: 'correct horse battery',
};

describe('RegistrationService.register', () => {
  beforeEach(() => vi.clearAllMocks());

  it('creates tenant + org + admin in one transaction and returns the workspace', async () => {
    const h = harness({});
    const out = await h.svc.register({
      ...base,
      subdomain: 'demo-co',
      timezone: 'Africa/Addis_Ababa',
    });
    expect(out).toMatchObject({ ok: true, email: 'owner@demo.test', workspace: 'demo-co' });
    expect(h.state.committed).toBe(true);
    const sqls = h.txSql.map((q) => q.sql);
    expect(sqls.some((s) => s.startsWith('INSERT INTO tenants'))).toBe(true);
    expect(sqls.some((s) => s.startsWith('INSERT INTO organizations'))).toBe(true);
    expect(sqls.some((s) => s.startsWith('INSERT INTO users'))).toBe(true);
    expect(sqls.some((s) => s.startsWith('INSERT IGNORE INTO user_roles'))).toBe(true);
    // Tenant + org carry the chosen time zone.
    const tz = h.txSql.find((q) => q.sql.startsWith('UPDATE tenants SET timezone'));
    expect(tz?.params).toEqual(['Africa/Addis_Ababa', 41]);
    const org = h.txSql.find((q) => q.sql.startsWith('INSERT INTO organizations'));
    expect(org?.params).toContain('Africa/Addis_Ababa');
    expect(h.mailer.send).toHaveBeenCalledTimes(1);
  });

  it('saves the organisation profile fields the admin provisioning form collects', async () => {
    const h = harness({});
    await h.svc.register({
      ...base,
      businessType: 'Private company',
      industry: 'Manufacturing',
      registrationNumber: 'REG-1',
      orgEmail: 'hello@demo.test',
      phone: '+251 11 000 0000',
      website: 'https://demo.test',
      country: 'Ethiopia',
      address: 'Bole Road, Addis Ababa, 1000',
      currency: 'ETB',
    });
    const upd = h.txSql.find((q) => q.sql.startsWith('UPDATE tenants SET business_type'));
    expect(upd).toBeDefined();
    expect(upd!.sql).toContain('country = ?');
    expect(upd!.sql).not.toContain('logo_url');
    expect(upd!.params).toEqual([
      'Private company',
      'Manufacturing',
      'REG-1',
      'hello@demo.test',
      '+251 11 000 0000',
      'https://demo.test',
      'Ethiopia',
      'Bole Road, Addis Ababa, 1000',
      'ETB',
      41,
    ]);
  });

  it('auto-generates a workspace address from the name when none is chosen', async () => {
    const h = harness({ takenSubdomains: ['demo-attendance-co'] });
    const out = await h.svc.register(base);
    expect(out.workspace).toBe('demo-attendance-co-2');
  });

  it('refuses when the platform has closed public registration (nothing written)', async () => {
    const h = harness({ registrationSetting: 'false' });
    await expect(h.svc.register(base)).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.txSql).toHaveLength(0);
    expect(await h.svc.isRegistrationOpen()).toBe(false);
  });

  it('treats a missing setting row as open (migration 022 seeds it true)', async () => {
    const h = harness({ registrationSetting: null });
    expect(await h.svc.isRegistrationOpen()).toBe(true);
  });

  it('rejects an email that already has an account', async () => {
    const h = harness({ existingEmail: true });
    await expect(h.svc.register(base)).rejects.toThrow(/already exists/);
    expect(h.txSql).toHaveLength(0);
  });

  it('rejects a workspace address that is taken (and rolls back)', async () => {
    const h = harness({ takenSubdomains: ['demo-co'] });
    await expect(h.svc.register({ ...base, subdomain: 'demo-co' })).rejects.toThrow(
      /already taken/,
    );
    expect(h.state.rolledBack).toBe(true);
    expect(h.state.committed).toBe(false);
  });

  it('maps the concurrent-signup duplicate-key race to a friendly 400', async () => {
    const dup = Object.assign(
      new Error("Duplicate entry 'owner@demo.test' for key 'users.uq_users_email'"),
      {
        code: 'ER_DUP_ENTRY',
      },
    );
    const h = harness({ failOn: (sql) => (sql.startsWith('INSERT INTO users') ? dup : null) });
    const err = await h.svc.register(base).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as Error).message).toMatch(/already exists/);
    expect(h.state.rolledBack).toBe(true);
    expect(h.mailer.send).not.toHaveBeenCalled();
  });

  it('rejects an unknown time zone before writing anything', async () => {
    const h = harness({});
    await expect(h.svc.register({ ...base, timezone: 'Mars/Olympus' })).rejects.toThrow(
      /time zone/,
    );
    expect(h.txSql).toHaveLength(0);
  });

  it('defaults the time zone to UTC', async () => {
    const h = harness({});
    await h.svc.register(base);
    const tz = h.txSql.find((q) => q.sql.startsWith('UPDATE tenants SET timezone'));
    expect(tz?.params?.[0]).toBe('UTC');
  });
});

describe('RegistrationService.verifyEmail', () => {
  it('records EMAIL method + time BEFORE flipping verification_status (MySQL SET order)', async () => {
    const h = harness({});
    const sql: string[] = [];
    const db = (h.svc as unknown as { db: { query: (q: string, p?: unknown[]) => Promise<unknown> } }).db;
    const orig = db.query.bind(db);
    db.query = async (q: string, p?: unknown[]) => {
      sql.push(q);
      if (q.includes('FROM users u JOIN organizations')) return [{ tenant_id: 41 }];
      return orig(q, p);
    };
    (h.svc as unknown as { tokens: { consume: () => Promise<number> } }).tokens.consume = async () => 63;
    (h.svc as unknown as { users: { markEmailVerified: () => Promise<void> } }).users.markEmailVerified =
      async () => undefined;
    await h.svc.verifyEmail('tok');
    const upd = sql.find((q) => q.includes('UPDATE tenants'))!;
    const iMethod = upd.indexOf('verification_method =');
    const iAt = upd.indexOf('verified_at =');
    const iStatus = upd.indexOf('verification_status = CASE');
    expect(iMethod).toBeGreaterThan(-1);
    expect(iAt).toBeGreaterThan(-1);
    expect(iStatus).toBeGreaterThan(iMethod);
    expect(iStatus).toBeGreaterThan(iAt);
  });
});

describe('RegisterSchema', () => {
  it('accepts the profile fields and treats a blank organisation email as absent', () => {
    const r = RegisterSchema.safeParse({ ...base, orgEmail: '', country: 'Kenya' });
    expect(r.success).toBe(true);
  });

  it('enforces column widths and email format', () => {
    expect(RegisterSchema.safeParse({ ...base, phone: 'x'.repeat(51) }).success).toBe(false);
    expect(RegisterSchema.safeParse({ ...base, orgEmail: 'not-an-email' }).success).toBe(false);
    expect(RegisterSchema.safeParse({ ...base, password: 'short' }).success).toBe(false);
  });
});

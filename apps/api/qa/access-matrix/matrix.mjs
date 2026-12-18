/**
 * Live tenant-isolation + plan/billing access matrix. Run through run.mts, which
 * seeds the QA tenants into the TEST database and starts a throwaway API on it.
 *
 *   A = Enterprise (every feature), B = Free (at its 2-device cap), C = PRO expired,
 *   plus a QA super admin. Every check is an HTTP call to the real API.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { proxyContextSigningInput } from '@attendance/contracts';
import { totpAt, totpStep } from '../../src/modules/auth/totp.js';

export async function runMatrix({ base, password, ids: IDS, db, proxySecret, apiLog = () => '' }) {
  const BASE = base;
  const PASS = password;
  const A = IDS.A,
    B = IDS.B,
    C = IDS.C;

  const results = [];
  let section = '';
  const sec = (s) => (section = s);

  /**
   * Every request is signed like the dashboard proxy signs it. Special keys in
   * `headers`: __clientIp (the browser IP to sign; default 198.51.100.1),
   * __unsigned (send the workspace headers WITHOUT a signature, as a direct
   * caller would), __badSig (sign, then tamper with the subdomain).
   */
  async function call(tok, method, path, body, headers = {}) {
    const { __clientIp = '198.51.100.1', __unsigned, __badSig, ...rest } = headers;
    const h = { ...rest };
    if (!__unsigned) {
      const f = {
        timestamp: String(Date.now()),
        kind: h['x-workspace-kind'] ?? '',
        subdomain: h['x-workspace-subdomain'] ?? '',
        clientIp: __clientIp,
      };
      h['x-proxy-ts'] = f.timestamp;
      h['x-proxy-signature'] = createHmac('sha256', proxySecret)
        .update(proxyContextSigningInput(f))
        .digest('hex');
      if (f.clientIp) h['x-client-ip'] = f.clientIp;
      if (__badSig) h['x-workspace-subdomain'] = __badSig;
    }
    if (tok) h.authorization = `Bearer ${tok}`;
    if (body !== undefined) h['content-type'] = 'application/json';
    const r = await fetch(BASE + path, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* csv / text */
    }
    return { status: r.status, json, text };
  }

  /** expect: number | number[] | (res)=>true|string */
  async function check(name, tok, method, path, body, expect, headers) {
    const res = await call(tok, method, path, body, headers);
    let ok,
      why = '';
    if (typeof expect === 'function') {
      const v = expect(res);
      ok = v === true;
      if (!ok) why = typeof v === 'string' ? v : 'predicate failed';
    } else {
      const want = Array.isArray(expect) ? expect : [expect];
      ok = want.includes(res.status);
      if (!ok) why = `want ${want.join('|')}`;
    }
    results.push({
      section,
      name,
      method,
      path,
      status: res.status,
      ok,
      why,
      detail: ok ? '' : (res.text || '').slice(0, 220),
    });
    return res;
  }
  const code = (res) =>
    res.json?.error?.code ?? res.json?.error ?? res.json?.code ?? res.json?.message?.error;
  const denied = (errCode) => (res) =>
    res.status === 403 && (!errCode || JSON.stringify(res.json).includes(errCode))
      ? true
      : `want 403 ${errCode ?? ''}`;
  const notFoundOrForbidden = [403, 404];
  const hidden = [404]; // cross-tenant: must not reveal existence
  const noLeak =
    (...markers) =>
    (res) => {
      if (res.status !== 200) return `status ${res.status}`;
      const hit = markers.find((m) => res.text.includes(m));
      return hit ? `LEAK: response contains "${hit}"` : true;
    };
  const pick = (res, ...keys) => {
    for (const k of keys) {
      const v = k.split('.').reduce((o, p) => (o == null ? o : o[p]), res.json);
      if (v != null) return v;
    }
    return undefined;
  };

  // Two-step state of the QA super admin (enrolled on its first sign-in).
  const mfa = { secret: null, recoveryCodes: [], lastStep: 0 };
  /** A TOTP code for a step not used yet (waits for the next 30 s step if needed). */
  async function freshCode(state = mfa) {
    let step = totpStep(Date.now());
    if (step <= state.lastStep) {
      await new Promise((r) => setTimeout(r, (state.lastStep + 1) * 30_000 - Date.now() + 200));
      step = totpStep(Date.now());
    }
    state.lastStep = step;
    return totpAt(state.secret, step);
  }

  // Two-step state of every other account login() enrolls (e.g. members once a
  // workspace policy requires it), kept apart from the super admin's.
  const otherMfa = new Map();
  const mfaOf = (email) => {
    if (email === 'qa-super@qa.test') return mfa;
    if (!otherMfa.has(email)) otherMfa.set(email, { secret: null, recoveryCodes: [], lastStep: 0 });
    return otherMfa.get(email);
  };

  async function login(email) {
    const st = mfaOf(email);
    let r = await call(null, 'POST', '/auth/login', { email, password: PASS });
    if (r.json?.mfaRequired === 'enroll') {
      const start = await call(null, 'POST', '/auth/mfa/enroll/start', {
        challenge: r.json.challenge,
      });
      st.secret = start.json?.secret;
      r = await call(null, 'POST', '/auth/mfa/enroll/confirm', {
        challenge: r.json.challenge,
        code: await freshCode(st),
      });
      st.recoveryCodes = r.json?.recoveryCodes ?? [];
    } else if (r.json?.mfaRequired === 'verify') {
      r = await call(null, 'POST', '/auth/mfa/verify', {
        challenge: r.json.challenge,
        code: await freshCode(st),
      });
    }
    const tok = r.json?.accessToken ?? r.json?.token ?? r.json?.access_token;
    if (!tok) throw new Error(`login ${email} failed: ${r.status} ${r.text.slice(0, 200)}`);
    return tok;
  }

  // ── logins ────────────────────────────────────────────────────────────────
  const tA = await login('qa-admin-a@qa.test');
  const tAv = await login('qa-viewer-a@qa.test');
  const tB = await login('qa-admin-b@qa.test');
  const tC = await login('qa-admin-c@qa.test');
  const tS = await login('qa-super@qa.test');

  // ── setup through the real API ────────────────────────────────────────────
  sec('setup (tenant A, Enterprise)');
  const devA = await check(
    'A creates device',
    tA,
    'POST',
    '/devices',
    {
      deviceCode: 'QA-A-DEV1',
      name: 'QA-A Gate',
      vendor: 'HIKVISION',
      host: '192.0.2.10',
      port: 80,
      username: 'admin',
      password: 'qa-dummy-pw',
      status: 'STOPPED',
    },
    [200, 201],
  );
  const devAId = pick(devA, 'id', 'device.id');
  const mapA = await check(
    'A creates mapping',
    tA,
    'POST',
    '/mappings',
    {
      externalEmployeeId: 'QA-A-EMP1',
      vendorUserId: '1001',
      deviceId: devAId,
      employeeName: 'QA-A Person',
    },
    [200, 201],
  );
  const mapAId = pick(mapA, 'id', 'mapping.id', '0.id', 'created.0.id');
  const intA = await check(
    'A creates integration',
    tA,
    'POST',
    '/integrations',
    {
      name: 'QA-A Hook',
      endpointUrl: 'http://192.0.2.20/hook',
      targetType: 'HRMS_WEBHOOK',
      authType: 'HMAC_SHA256',
    },
    [200, 201],
  );
  const intAId = pick(intA, 'id', 'integration.id');
  const roleA = await check(
    'A creates role',
    tA,
    'POST',
    '/roles',
    { code: 'QA_A_ROLE', name: 'QA-A Role', permissionIds: [] },
    [200, 201],
  );
  const roleAId = pick(roleA, 'id');
  const userA2 = await check(
    'A creates user',
    tA,
    'POST',
    '/users',
    { email: 'qa-extra-a@qa.test', fullName: 'QA-A Extra', password: PASS, roleIds: [] },
    [200, 201],
  );
  const userA2Id = pick(userA2, 'id', 'user.id');
  // device must be running to accept a simulated punch
  await call(tA, 'PATCH', `/devices/${devAId}`, { status: 'ONLINE' });
  const sim = await check(
    'A simulates a punch',
    tA,
    'POST',
    '/punches/simulate',
    { deviceCode: 'QA-A-DEV1', vendorUserId: '1001', punchType: 'IN' },
    [200, 201],
  );
  await call(tA, 'PATCH', `/devices/${devAId}`, { status: 'STOPPED' });
  const liveA = await call(tA, 'GET', '/punches?limit=5');
  const punchA = (liveA.json?.items ?? liveA.json?.data ?? liveA.json ?? [])[0] ?? {};
  const punchAId = punchA.id;
  const fingerprintA = punchA.fingerprint ?? punchA.eventFingerprint;
  // A has no live receiver, so no outbox row exists: add one event + a failed attempt to A's
  // receiver directly in attendance_test (event id = punch fingerprint), for the recovery checks.
  if (fingerprintA && Number.isInteger(intAId)) {
    await db.query(
      `INSERT INTO outbox_events (event_id, aggregate_type, aggregate_id, event_type, payload, status, organization_id, published_at)
     VALUES (?, 'attendance', ?, 'attendance.punch', JSON_OBJECT('organizationId', ?, 'note', 'QA-A event'), 'PUBLISHED', ?, NOW(6))`,
      [fingerprintA, fingerprintA, Number(A.org), Number(A.org)],
    );
    await db.query(
      `INSERT INTO delivery_attempts (integration_id, outbox_event_id, status, http_status_code, error_message, attempt_number)
     VALUES (?, ?, 'FAILED', 500, 'QA-A receiver error', 1)`,
      [intAId, fingerprintA],
    );
  }
  const delivA = await call(tA, 'GET', '/recovery/deliveries?status=all&limit=5');
  const delivItems = delivA.json?.items ?? delivA.json?.data ?? [];
  const eventAId = delivItems[0]?.eventId ?? delivItems[0]?.event_id ?? fingerprintA; // event id = punch fingerprint
  const prA = await check(
    'A requests a plan change',
    tA,
    'POST',
    '/plan-requests',
    { planId: 2, billingCycle: 'MONTHLY', reason: 'qa' },
    [200, 201],
  );
  const prAId = pick(prA, 'id', 'request.id');
  const payA = await check(
    'A starts a (simulated) payment',
    tA,
    'POST',
    '/payments/initiate',
    { planId: 3, billingCycle: 'MONTHLY' },
    [200, 201],
  );
  const txA = pick(payA, 'txRef', 'tx_ref', 'payment.txRef');
  const auditA = await call(tA, 'GET', '/audit-logs?limit=1');
  const auditAId = (auditA.json?.items ?? auditA.json?.data ?? [])[0]?.id;

  sec('setup (tenant B, Free)');
  const devB1 = await check(
    'B creates device 1',
    tB,
    'POST',
    '/devices',
    {
      deviceCode: 'QA-B-DEV1',
      name: 'QA-B Gate 1',
      vendor: 'HIKVISION',
      host: '192.0.2.30',
      port: 80,
      status: 'STOPPED',
    },
    [200, 201],
  );
  const devB1Id = pick(devB1, 'id');
  await check(
    'B creates device 2',
    tB,
    'POST',
    '/devices',
    {
      deviceCode: 'QA-B-DEV2',
      name: 'QA-B Gate 2',
      vendor: 'HIKVISION',
      host: '192.0.2.31',
      port: 80,
      status: 'STOPPED',
    },
    [200, 201],
  );
  const mapB = await check(
    'B creates mapping',
    tB,
    'POST',
    '/mappings',
    { externalEmployeeId: 'QA-B-EMP1', vendorUserId: '2001', deviceId: devB1Id },
    [200, 201],
  );
  const mapBId = pick(mapB, 'id', 'mapping.id');

  const ids = {
    devAId,
    mapAId,
    intAId,
    roleAId,
    userA2Id,
    punchAId,
    eventAId,
    prAId,
    txA,
    auditAId,
    devB1Id,
    mapBId,
    fingerprintA,
  };
  const missing = Object.entries(ids)
    .filter(([, v]) => v == null)
    .map(([k]) => k);
  if (missing.length) console.log(`setup could not read: ${missing.join(', ')}`);

  // ── 1. unauthenticated ────────────────────────────────────────────────────
  sec('1 · no token → 401');
  for (const [m, p] of [
    ['GET', '/devices'],
    ['GET', '/punches'],
    ['GET', '/mappings'],
    ['GET', '/integrations'],
    ['GET', '/recovery/deliveries'],
    ['GET', '/users'],
    ['GET', '/roles'],
    ['GET', '/audit-logs'],
    ['GET', '/subscriptions/me'],
    ['GET', '/payments/me'],
    ['GET', '/plan-requests/me'],
    ['GET', '/dashboard/summary'],
    ['GET', '/tenant-management'],
    ['GET', '/platform/analytics'],
    ['GET', '/plans'],
    ['POST', '/devices'],
    ['GET', `/punches/collection/${devAId}`],
    ['GET', '/punches/export'],
    ['GET', '/organizations'],
    ['GET', '/tenant/profile'],
    ['GET', '/workspaces'],
  ]) {
    await check(`${m} ${p}`, null, m, p, m === 'GET' ? undefined : {}, 401);
  }

  // ── 2. cross-tenant by id (B → A) ─────────────────────────────────────────
  sec('2 · B reaches A’s records by id → 404');
  const x = [
    ['GET', `/devices/${devAId}`],
    ['PATCH', `/devices/${devAId}`, { name: 'pwn' }],
    ['DELETE', `/devices/${devAId}`],
    ['POST', `/devices/${devAId}/probe`, {}],
    ['POST', `/devices/${devAId}/probe-settings`, {}],
    ['POST', `/devices/${devAId}/push-token`, {}],
    ['DELETE', `/devices/${devAId}/push-token`],
    ['GET', `/punches/collection/${devAId}`],
    ['GET', `/mappings/${mapAId}`],
    ['PATCH', `/mappings/${mapAId}`, { employeeName: 'pwn' }],
    ['DELETE', `/mappings/${mapAId}`],
    ['GET', `/integrations/${intAId}`],
    ['PUT', `/integrations/${intAId}`, { name: 'pwn' }],
    ['DELETE', `/integrations/${intAId}`],
    ['GET', `/roles/${roleAId}`],
    ['PATCH', `/roles/${roleAId}`, { name: 'pwn' }],
    ['PATCH', `/roles/${roleAId}/permissions`, { permissionIds: [] }],
    ['DELETE', `/roles/${roleAId}`],
    ['GET', `/users/${userA2Id}`],
    ['PATCH', `/users/${userA2Id}`, { fullName: 'pwn' }],
    ['PATCH', `/users/${userA2Id}/status`, { active: false }],
    ['POST', `/users/${userA2Id}/reset-password`, { newPassword: 'Pwned#12345' }],
    ['PATCH', `/users/${userA2Id}/roles`, { roleIds: [] }],
    ['DELETE', `/users/${userA2Id}`],
    ['DELETE', `/punches/${punchAId}`],
    ['POST', `/punches/${punchAId}/reemit`, {}],
    ['GET', `/recovery/deliveries/${eventAId}`],
    ['GET', `/payments/${txA}/status`],
    ['POST', `/payments/${txA}/confirm`, {}],
    ['GET', `/audit-logs/${auditAId}`],
  ];
  for (const [m, p, body] of x)
    await check(`${m} ${p.replace(/\d+|[A-Za-z0-9_-]{20,}/g, ':id')}`, tB, m, p, body, hidden);
  // Plan requests: the update is filtered by the caller's tenant, so a foreign id gets the
  // same generic 400 as an own request in the wrong state (no existence oracle) — and A's
  // request must be untouched afterwards.
  await check(
    'POST /plan-requests/:A/withdraw (generic refusal)',
    tB,
    'POST',
    `/plan-requests/${prAId}/withdraw`,
    {},
    [400, 404],
  );
  await check(
    'POST /plan-requests/:A/respond (generic refusal)',
    tB,
    'POST',
    `/plan-requests/${prAId}/respond`,
    { message: 'x' },
    [400, 404],
  );
  await check('A’s plan request still open', tA, 'GET', '/plan-requests/me', undefined, (r) =>
    (r.json ?? []).some((q) => q.id === prAId && q.status === 'PENDING')
      ? true
      : 'A’s request changed',
  );

  sec('2b · A (Enterprise) reaches B’s records on plan-gated routes → 404');
  await check('POST /punches/sync/:B-device', tA, 'POST', `/punches/sync/${devB1Id}`, {}, hidden);
  await check(
    'POST /punches/sync/fetch B device',
    tA,
    'POST',
    '/punches/sync/fetch',
    { deviceId: devB1Id, from: '2026-12-01', to: '2026-12-17' },
    [400, 404],
  );
  await check('GET /mappings/:B', tA, 'GET', `/mappings/${mapBId}`, undefined, hidden);
  await check(
    'POST /integrations/test-reachability with B’s integration id',
    tB,
    'POST',
    '/integrations/test-reachability',
    { integrationId: intAId },
    notFoundOrForbidden,
  );

  sec('3 · lists and filters never show another tenant');
  const markersA = ['QA-A', 'qa-alpha', 'qa-admin-a', 'qa-extra-a', 'QA A'];
  // Positive controls: A sees its own records, so the leak checks below can detect a leak.
  const sees =
    (...m) =>
    (r) =>
      r.status === 200 && m.every((x) => r.text.includes(x))
        ? true
        : `own data missing (${r.status})`;
  await check('control: A sees own devices', tA, 'GET', '/devices', undefined, sees('QA-A-DEV1'));
  await check(
    'control: A sees own punch',
    tA,
    'GET',
    `/punches?search=${fingerprintA}`,
    undefined,
    sees(fingerprintA),
  );
  await check(
    'control: A sees own delivery',
    tA,
    'GET',
    `/recovery/deliveries?status=all&search=${fingerprintA}`,
    undefined,
    sees(fingerprintA),
  );
  await check(
    'control: A opens own delivery',
    tA,
    'GET',
    `/recovery/deliveries/${fingerprintA}`,
    undefined,
    sees('QA-A receiver error'),
  );
  for (const p of [
    '/devices',
    '/mappings',
    '/integrations',
    '/integrations/stats',
    '/roles',
    '/users',
    '/punches',
    '/punches/live',
    '/punches/sync/jobs',
    '/recovery/deliveries?status=all',
    '/recovery/stats',
    '/organizations',
    '/tenant/profile',
    '/audit-logs',
    '/audit-logs/facets',
    '/dashboard/summary',
    '/subscriptions/me',
    '/payments/me',
    '/plan-requests/me',
    '/activation-codes/me',
  ]) {
    await check(`B GET ${p}`, tB, 'GET', p, undefined, noLeak(...markersA));
  }
  await check(
    'B GET /punches?organizationId=<A org>',
    tB,
    'GET',
    `/punches?organizationId=${A.org}`,
    undefined,
    noLeak(...markersA),
  );
  await check(
    'B GET /punches?deviceId=<A device>',
    tB,
    'GET',
    `/punches?deviceId=${devAId}`,
    undefined,
    noLeak(...markersA),
  );
  await check(
    'B GET /punches?search=<A fingerprint>',
    tB,
    'GET',
    `/punches?search=${fingerprintA}`,
    undefined,
    noLeak(...markersA, fingerprintA ?? 'x'),
  );
  await check(
    'B GET /recovery/deliveries?search=<A fingerprint>',
    tB,
    'GET',
    `/recovery/deliveries?status=all&search=${fingerprintA}`,
    undefined,
    noLeak(...markersA, fingerprintA ?? 'x'),
  );
  await check(
    'B GET /mappings?organizationId=<A org>',
    tB,
    'GET',
    `/mappings?organizationId=${A.org}`,
    undefined,
    noLeak(...markersA),
  );
  await check(
    'B GET /audit-logs?tenantId=<A>',
    tB,
    'GET',
    `/audit-logs?tenantId=${A.tenant}`,
    undefined,
    noLeak(...markersA),
  );

  sec('4 · body/header injection of another tenant');
  const injDev = await check(
    'B POST /devices organizationId=<A org>',
    tB,
    'POST',
    '/devices',
    {
      deviceCode: 'QA-INJ-DEV',
      name: 'inj',
      vendor: 'HIKVISION',
      host: '192.0.2.40',
      organizationId: A.org,
      status: 'STOPPED',
    },
    (r) =>
      r.status !== 201 && r.status !== 200
        ? true
        : r.json?.organizationId == A.org || r.json?.organization_id == A.org
          ? 'LEAK: created in A'
          : true,
  );
  await check(
    'B POST /mappings onto A device + A org',
    tB,
    'POST',
    '/mappings',
    { externalEmployeeId: 'QA-INJ', vendorUserId: '9', deviceId: devAId, organizationId: A.org },
    [400, 403, 404],
  );
  const injInt = await check(
    'B POST /integrations tenantId/organizationId=<A>',
    tB,
    'POST',
    '/integrations',
    {
      name: 'QA-INJ hook',
      endpointUrl: 'http://192.0.2.50/h',
      organizationId: String(A.org),
      tenantId: String(A.tenant),
    },
    [400, 403, 404],
  );
  await check(
    'B PATCH own user with A’s role',
    tB,
    'PATCH',
    `/users/${B.users.viewer}/roles`,
    { roleIds: [roleAId] },
    [400, 403, 404],
  );
  await check('B token on A’s workspace host', tB, 'GET', '/devices', undefined, 403, {
    'x-workspace-kind': 'tenant',
    'x-workspace-subdomain': 'qa-alpha',
  });
  await check('A list unaffected by B’s attempts', tA, 'GET', '/devices', undefined, (r) =>
    r.text.includes('QA-INJ') ? 'LEAK: injected device visible to A' : true,
  );
  await check('A integrations unaffected', tA, 'GET', '/integrations', undefined, (r) =>
    r.text.includes('QA-INJ') ? 'LEAK: injected integration visible to A' : true,
  );

  sec('5 · platform-only routes refused to tenant admins');
  for (const [m, p, body] of [
    ['GET', '/tenant-management'],
    ['GET', '/tenant-management/stats'],
    ['GET', `/tenant-management/${B.tenant}`],
    ['POST', `/tenant-management/${B.tenant}/suspend`, {}],
    ['GET', '/tenants'],
    ['POST', '/tenants', { name: 'x' }],
    ['GET', '/platform/analytics'],
    ['GET', '/platform/audit'],
    ['GET', '/platform/settings'],
    ['POST', `/platform/impersonate/${B.tenant}`, {}],
    ['POST', '/plans', { code: 'X', name: 'x' }],
    ['PUT', '/plans/1', { name: 'x' }],
    ['DELETE', '/plans/1'],
    ['GET', `/subscriptions/tenant/${B.tenant}`],
    ['POST', `/subscriptions/tenant/${A.tenant}`, { planId: 3 }],
    ['POST', `/subscriptions/tenant/${A.tenant}/extend`, { days: 30 }],
    ['GET', '/plan-requests'],
    ['POST', `/plan-requests/${prAId}/approve`, {}],
    ['POST', '/activation-codes', { planId: 3 }],
    ['GET', `/activation-codes/tenant/${A.tenant}`],
    ['GET', `/payments/tenant/${B.tenant}`],
    ['GET', '/workspaces'],
    ['GET', '/settings/infra'],
    ['POST', '/onboarding/provision', {}],
  ]) {
    await check(`A ${m} ${p}`, tA, m, p, body, [403, 404]);
  }
  await check(
    'A GET /payments/tenant/<own>',
    tA,
    'GET',
    `/payments/tenant/${A.tenant}`,
    undefined,
    [200, 403],
  );

  sec('6 · viewer cannot write');
  for (const [m, p, body] of [
    ['POST', '/devices', { deviceCode: 'V', name: 'v', vendor: 'HIKVISION' }],
    ['DELETE', `/devices/${devAId}`],
    ['POST', '/mappings', { externalEmployeeId: 'v', vendorUserId: 'v' }],
    ['POST', '/users', { email: 'v@qa.test' }],
    ['POST', '/roles', { code: 'V', name: 'v' }],
    ['POST', '/plan-requests', { planId: 2 }],
    ['POST', '/payments/initiate', { planId: 2 }],
    ['POST', '/punches/purge', { confirm: true }],
    ['POST', '/integrations', { name: 'v' }],
    ['POST', '/recovery/redeliver', { eventIds: [eventAId] }],
  ]) {
    await check(`viewer ${m} ${p}`, tAv, m, p, body, 403);
  }

  sec('7 · Free plan (B): plan features and limits');
  await check(
    'POST /integrations (webhooks)',
    tB,
    'POST',
    '/integrations',
    { name: 'QA-B hook', endpointUrl: 'http://192.0.2.60/h' },
    denied('FEATURE_NOT_IN_PLAN'),
  );
  await check(
    'POST /mappings/bulk/validate (bulk_import)',
    tB,
    'POST',
    '/mappings/bulk/validate',
    { rows: [{ externalEmployeeId: 'x', vendorUserId: '1' }] },
    denied('FEATURE_NOT_IN_PLAN'),
  );
  await check(
    'POST /mappings/bulk/import (bulk_import)',
    tB,
    'POST',
    '/mappings/bulk/import',
    { rows: [{ externalEmployeeId: 'x', vendorUserId: '1' }] },
    denied('FEATURE_NOT_IN_PLAN'),
  );
  await check(
    'GET /punches/export (export)',
    tB,
    'GET',
    '/punches/export',
    undefined,
    denied('FEATURE_NOT_IN_PLAN'),
  );
  await check(
    'POST /punches/sync/fetch (manual_sync)',
    tB,
    'POST',
    '/punches/sync/fetch',
    { deviceId: devB1Id, from: '2026-12-01', to: '2026-12-17' },
    denied('FEATURE_NOT_IN_PLAN'),
  );
  await check(
    'POST /punches/sync/:id (manual_sync)',
    tB,
    'POST',
    `/punches/sync/${devB1Id}`,
    {},
    denied('FEATURE_NOT_IN_PLAN'),
  );
  await check(
    'POST /punches/sync (manual_sync)',
    tB,
    'POST',
    '/punches/sync',
    {},
    denied('FEATURE_NOT_IN_PLAN'),
  );
  await check(
    'POST /recovery/redeliver (punch_log_recovery)',
    tB,
    'POST',
    '/recovery/redeliver',
    { eventIds: ['x'] },
    denied('FEATURE_NOT_IN_PLAN'),
  );
  await check(
    '3rd device over Free limit (2)',
    tB,
    'POST',
    '/devices',
    {
      deviceCode: 'QA-B-DEV3',
      name: 'QA-B Gate 3',
      vendor: 'HIKVISION',
      host: '192.0.2.32',
      status: 'STOPPED',
    },
    denied('DEVICE_LIMIT_REACHED'),
  );
  await check(
    '3rd user fits Free limit (3)',
    tB,
    'POST',
    '/users',
    { email: 'qa-extra-b@qa.test', fullName: 'QA-B Extra', password: PASS },
    [200, 201],
  );
  await check(
    '4th user over Free limit',
    tB,
    'POST',
    '/users',
    { email: 'qa-extra2-b@qa.test', fullName: 'QA-B Extra2', password: PASS },
    denied('USER_LIMIT_REACHED'),
  );
  for (const p of [
    '/devices',
    '/punches',
    '/integrations',
    '/recovery/deliveries?status=all',
    '/mappings',
    '/subscriptions/me',
  ]) {
    await check(`reads stay open: GET ${p}`, tB, 'GET', p, undefined, 200);
  }
  await check(
    'B can request an upgrade',
    tB,
    'POST',
    '/plan-requests',
    { planId: 2, billingCycle: 'MONTHLY', reason: 'qa' },
    [200, 201],
  );

  sec('8 · expired plan (C): writes blocked, reads + renewal open');
  await check(
    'POST /devices',
    tC,
    'POST',
    '/devices',
    {
      deviceCode: 'QA-C-DEV1',
      name: 'QA-C',
      vendor: 'HIKVISION',
      host: '192.0.2.70',
      status: 'STOPPED',
    },
    denied('SUBSCRIPTION_EXPIRED'),
  );
  await check(
    'POST /mappings',
    tC,
    'POST',
    '/mappings',
    { externalEmployeeId: 'c', vendorUserId: '1' },
    (r) => (r.status === 403 ? true : `want 403, got ${r.status}`),
  );
  await check(
    'POST /roles',
    tC,
    'POST',
    '/roles',
    { code: 'QA_C_ROLE', name: 'c' },
    denied('SUBSCRIPTION_EXPIRED'),
  );
  await check(
    'POST /users',
    tC,
    'POST',
    '/users',
    { email: 'qa-extra-c@qa.test', fullName: 'c', password: PASS },
    denied('SUBSCRIPTION_EXPIRED'),
  );
  await check(
    'POST /integrations',
    tC,
    'POST',
    '/integrations',
    { name: 'c', endpointUrl: 'http://192.0.2.80/h' },
    denied('SUBSCRIPTION_EXPIRED'),
  );
  await check(
    'POST /punches/simulate',
    tC,
    'POST',
    '/punches/simulate',
    { vendorUserId: '1' },
    (r) => (r.status === 403 || r.status === 404 ? true : `got ${r.status}`),
  );
  await check(
    'POST /punches/purge',
    tC,
    'POST',
    '/punches/purge',
    { confirm: true },
    denied('SUBSCRIPTION_EXPIRED'),
  );
  for (const p of [
    '/devices',
    '/punches',
    '/users',
    '/roles',
    '/integrations',
    '/recovery/deliveries?status=all',
    '/subscriptions/me',
    '/audit-logs',
  ]) {
    await check(`reads stay open: GET ${p}`, tC, 'GET', p, undefined, 200);
  }
  await check(
    'GET /punches/export while expired',
    tC,
    'GET',
    '/punches/export',
    undefined,
    [200, 403],
  );
  await check(
    'deactivate own viewer (access removal allowed)',
    tC,
    'PATCH',
    `/users/${C.users.viewer}/status`,
    { active: false },
    [200, 201],
  );
  await check(
    'renewal request allowed while expired',
    tC,
    'POST',
    '/plan-requests',
    { planId: 2, billingCycle: 'MONTHLY', reason: 'renew' },
    [200, 201],
  );
  await check(
    'payment allowed while expired',
    tC,
    'POST',
    '/payments/initiate',
    { planId: 2, billingCycle: 'MONTHLY' },
    [200, 201],
  );

  sec('9 · super admin');
  for (const p of [
    '/tenant-management',
    '/platform/analytics',
    '/plan-requests',
    `/subscriptions/tenant/${B.tenant}`,
    '/workspaces',
  ]) {
    await check(`super GET ${p}`, tS, 'GET', p, undefined, 200);
  }
  // A platform admin enters a tenant workspace only through the audited
  // switcher; a password sign-in token is refused on the tenant's host.
  const WS_B = { 'x-workspace-kind': 'tenant', 'x-workspace-subdomain': 'qa-beta' };
  const WS_A = { 'x-workspace-kind': 'tenant', 'x-workspace-subdomain': 'qa-alpha' };
  await check(
    'super password-login token on B host refused (switcher required)',
    tS,
    'GET',
    '/devices',
    undefined,
    denied('WORKSPACE_SWITCH_REQUIRED'),
    WS_B,
  );
  await check(
    'super password-login token: /auth/me refused on B host',
    tS,
    'GET',
    '/auth/me',
    undefined,
    denied('WORKSPACE_SWITCH_REQUIRED'),
    WS_B,
  );
  await check(
    'super password-login token on admin host still works',
    tS,
    'GET',
    '/devices',
    undefined,
    200,
    {
      'x-workspace-kind': 'admin',
    },
  );
  await check(
    'super on B host may still ask for its admin handoff (the way out)',
    tS,
    'POST',
    '/auth/handoff',
    undefined,
    (r) =>
      r.status === 200 && r.json?.destination?.kind === 'admin' ? true : `status ${r.status}`,
    WS_B,
  );
  const ho = await check(
    'super switcher: handoff to B issued',
    tS,
    'POST',
    '/auth/handoff',
    { target: { kind: 'tenant', subdomain: 'qa-beta' } },
    (r) => (r.status === 200 && r.json?.ticket ? true : `status ${r.status}`),
    { 'x-workspace-kind': 'admin' },
  );
  const ex = await check(
    'super switcher: ticket exchanged on B host',
    null,
    'POST',
    '/auth/handoff/exchange',
    { ticket: ho.json?.ticket },
    (r) => (r.status === 200 && r.json?.token ? true : `status ${r.status}`),
    WS_B,
  );
  const tSB = ex.json?.token;
  await check(
    'ticket is single-use',
    null,
    'POST',
    '/auth/handoff/exchange',
    { ticket: ho.json?.ticket },
    401,
  );
  await check('switcher session works on B host', tSB, 'GET', '/auth/me', undefined, 200, WS_B);
  await check(
    'switcher session for B refused on A host',
    tSB,
    'GET',
    '/devices',
    undefined,
    denied('WORKSPACE_SWITCH_REQUIRED'),
    WS_A,
  );
  await new Promise((r) => setTimeout(r, 1500)); // audit writes are fire-and-forget
  const sw = await call(tS, 'GET', '/platform/audit?limit=50&action=WORKSPACE_SWITCH');
  results.push({
    section,
    name: 'switch into B is audited (WORKSPACE_SWITCH)',
    method: 'GET',
    path: '/platform/audit',
    status: sw.status,
    ok: sw.status === 200 && sw.text.includes('qa-beta'),
    why: 'no WORKSPACE_SWITCH entry for qa-beta',
    detail: '',
  });
  await check(
    'super in B workspace sees only B devices',
    tSB,
    'GET',
    '/devices',
    undefined,
    noLeak(...markersA),
    { 'x-workspace-kind': 'tenant', 'x-workspace-subdomain': 'qa-beta' },
  );
  const ovr = await check(
    'super in Free B workspace: plan override allowed',
    tSB,
    'GET',
    '/punches/export',
    undefined,
    200,
    { 'x-workspace-kind': 'tenant', 'x-workspace-subdomain': 'qa-beta' },
  );
  await new Promise((r) => setTimeout(r, 1500)); // audit writes are fire-and-forget
  const audits = await call(tS, 'GET', '/platform/audit?limit=50&action=SUBSCRIPTION_OVERRIDE');
  results.push({
    section,
    name: 'override is audited (SUBSCRIPTION_OVERRIDE)',
    method: 'GET',
    path: '/platform/audit',
    status: audits.status,
    ok: audits.text.includes('SUBSCRIPTION_OVERRIDE'),
    why: 'no SUBSCRIPTION_OVERRIDE entry',
    detail: '',
  });
  // Impersonation is session-based: the admin's own token becomes read-only, confined to B.
  await check(
    'impersonation starts',
    tS,
    'POST',
    `/platform/impersonate/${B.tenant}`,
    { reason: 'qa read-only check' },
    [200, 201],
  );
  await check('impersonating: reads confined to B', tS, 'GET', '/devices', undefined, (r) =>
    r.status !== 200
      ? `status ${r.status}`
      : r.text.includes('QA-A')
        ? 'LEAK: sees A while impersonating B'
        : r.text.includes('QA-B')
          ? true
          : 'B devices missing',
  );
  await check(
    'impersonating: write refused',
    tS,
    'POST',
    '/devices',
    { deviceCode: 'IMP', name: 'imp', vendor: 'HIKVISION' },
    403,
  );
  await check('impersonation stops', tS, 'POST', '/platform/impersonation/stop', {}, [200, 201]);
  await check(
    'after stop: write path open again (validation, not read-only)',
    tS,
    'POST',
    '/devices',
    {},
    (r) => (r.status === 400 ? true : `got ${r.status}`),
  );

  sec('9b · workspace sign-in pages accept only their own accounts');
  {
    // Sign-in is rate limited per browser IP (10/min). This block signs its own
    // client IP, so it has its own budget — which also proves the limit is
    // per client, not shared by everyone behind the proxy.
    const IP = { __clientIp: '198.51.100.2' };
    const loginOn = (email, password, headers) =>
      call(null, 'POST', '/auth/login', { email, password }, { ...IP, ...headers });
    const ADMIN_HOST = { 'x-workspace-kind': 'admin' };
    const ALPHA = { 'x-workspace-kind': 'tenant', 'x-workspace-subdomain': 'qa-alpha' };
    const BETA = { 'x-workspace-kind': 'tenant', 'x-workspace-subdomain': 'qa-beta' };
    const wrong = await loginOn('qa-admin-a@qa.test', 'not-the-password', ALPHA);
    const sameAsWrongPassword = (r) =>
      r.status === 401 &&
      wrong.status === 401 &&
      r.json?.error?.message === wrong.json?.error?.message &&
      r.json?.error?.code === wrong.json?.error?.code
        ? true
        : `status ${r.status} / "${r.json?.error?.message}" vs wrong-password "${wrong.json?.error?.message}"`;
    // Accepted = a session, or (platform admin) the two-step challenge.
    const signedIn = (r) =>
      r.status === 200 && (r.json?.token || r.json?.mfaRequired) ? true : `status ${r.status}`;
    const rows = [
      [
        'super admin on tenant B page → refused like a wrong password',
        'qa-super@qa.test',
        BETA,
        sameAsWrongPassword,
      ],
      ['super admin on admin page → signed in', 'qa-super@qa.test', ADMIN_HOST, signedIn],
      ['super admin on central page → signed in', 'qa-super@qa.test', {}, signedIn],
      ['A admin on A page → signed in', 'qa-admin-a@qa.test', ALPHA, signedIn],
      ['A viewer on A page → signed in', 'qa-viewer-a@qa.test', ALPHA, signedIn],
      [
        'A admin on B page → refused like a wrong password',
        'qa-admin-a@qa.test',
        BETA,
        sameAsWrongPassword,
      ],
      [
        'A admin on admin page → refused like a wrong password',
        'qa-admin-a@qa.test',
        ADMIN_HOST,
        sameAsWrongPassword,
      ],
      [
        'B admin on unknown tenant page → refused',
        'qa-admin-b@qa.test',
        { 'x-workspace-kind': 'tenant', 'x-workspace-subdomain': 'qa-nope' },
        sameAsWrongPassword,
      ],
    ];
    for (const [name, email, headers, expect] of rows) {
      await check(name, null, 'POST', '/auth/login', { email, password: PASS }, expect, {
        ...IP,
        ...headers,
      });
    }
    await new Promise((r) => setTimeout(r, 1500)); // audit writes are fire-and-forget
    const refusedAudit = await call(tS, 'GET', '/platform/audit?limit=100&action=LOGIN_FAILED');
    results.push({
      section,
      name: 'refusal is audited with its real reason',
      method: 'GET',
      path: '/platform/audit',
      status: refusedAudit.status,
      ok: refusedAudit.status === 200 && refusedAudit.text.includes('may not sign in on the'),
      why: 'no LOGIN_FAILED "may not sign in" entry',
      detail: '',
    });
  }

  sec('9c · two-step verification + signed proxy context');
  {
    const IP = { __clientIp: '198.51.100.3' };
    const pw = await call(
      null,
      'POST',
      '/auth/login',
      { email: 'qa-super@qa.test', password: PASS },
      { ...IP, 'x-workspace-kind': 'admin' },
    );
    results.push({
      section,
      name: 'super admin password alone → challenge, no session',
      method: 'POST',
      path: '/auth/login',
      status: pw.status,
      ok: pw.status === 200 && pw.json?.mfaRequired === 'verify' && !pw.json?.token,
      why: 'want mfaRequired=verify without a token',
      detail: pw.ok ? '' : pw.text.slice(0, 200),
    });
    const ch = pw.json?.challenge;
    await check(
      'wrong code refused',
      null,
      'POST',
      '/auth/mfa/verify',
      { challenge: ch, code: '000000' },
      401,
      IP,
    );
    await check(
      'enrolling again over an active authenticator refused',
      null,
      'POST',
      '/auth/mfa/enroll/start',
      { challenge: ch },
      400,
      IP,
    );
    const rc = mfa.recoveryCodes[0];
    const viaRecovery = await check(
      'recovery code completes the sign-in',
      null,
      'POST',
      '/auth/mfa/verify',
      { challenge: ch, code: rc },
      (r) => (r.status === 200 && r.json?.token ? true : `status ${r.status}`),
      IP,
    );
    await check(
      'the used challenge cannot be reused',
      null,
      'POST',
      '/auth/mfa/verify',
      { challenge: ch, code: rc },
      401,
      IP,
    );
    const pw2 = await call(
      null,
      'POST',
      '/auth/login',
      { email: 'qa-super@qa.test', password: PASS },
      IP,
    );
    await check(
      'a recovery code works only once',
      null,
      'POST',
      '/auth/mfa/verify',
      { challenge: pw2.json?.challenge, code: rc },
      401,
      IP,
    );
    await check(
      'bogus challenge refused',
      null,
      'POST',
      '/auth/mfa/verify',
      { challenge: 'nope', code: '123456' },
      401,
      IP,
    );
    await check(
      'recovery-code session works',
      viaRecovery.json?.token,
      'GET',
      '/auth/me',
      undefined,
      200,
      {
        'x-workspace-kind': 'admin',
      },
    );

    // Workspace headers without a valid proxy signature are ignored: a B admin
    // claiming A's host is simply treated as B, never as A.
    await check(
      'unsigned workspace headers ignored (B stays in B, no A data)',
      tB,
      'GET',
      '/devices',
      undefined,
      noLeak(...markersA),
      { 'x-workspace-kind': 'tenant', 'x-workspace-subdomain': 'qa-alpha', __unsigned: true },
    );
    await check(
      'tampered signature ignored (super token cannot claim a tenant host)',
      tS,
      'GET',
      '/devices',
      undefined,
      200,
      { 'x-workspace-kind': 'tenant', 'x-workspace-subdomain': 'qa-gamma', __badSig: 'qa-beta' },
    );
  }

  sec('9d · two-step sign-in management (self-service, workspace policy, admin reset)');
  // Tenant A admin's live session after it turns on two-step (its first one is
  // signed out everywhere then); later sections reuse it.
  let tAlive = tA;
  {
    const IP = { __clientIp: '198.51.100.4' };
    const WS_A = { ...IP, 'x-workspace-kind': 'tenant', 'x-workspace-subdomain': 'qa-alpha' };
    const WS_B = { ...IP, 'x-workspace-kind': 'tenant', 'x-workspace-subdomain': 'qa-beta' };
    const aMfa = { secret: null, lastStep: 0 };

    await check(
      'A status: off, optional',
      tA,
      'GET',
      '/auth/mfa/status',
      undefined,
      (r) =>
        r.status === 200 && r.json?.enabled === false && r.json?.requiredBy === null
          ? true
          : `status ${r.status} ${JSON.stringify(r.json)}`,
      WS_A,
    );
    await check(
      'A cannot change the policy without its own two-step session (step-up)',
      tA,
      'PUT',
      '/security/mfa/policy',
      { policy: 'ALL' },
      denied('MFA_STEP_UP_REQUIRED'),
      WS_A,
    );
    await check(
      'A viewer cannot change the policy (permission)',
      tAv,
      'PUT',
      '/security/mfa/policy',
      { policy: 'ALL' },
      403,
      WS_A,
    );
    const st = await check(
      'A starts authenticator setup',
      tA,
      'POST',
      '/auth/mfa/authenticator/start',
      {},
      (r) =>
        r.status === 200 && r.json?.otpauthUri?.startsWith('otpauth://totp/')
          ? true
          : `status ${r.status}`,
      WS_A,
    );
    aMfa.secret = st.json?.secret;
    await check(
      'wrong setup code refused',
      tA,
      'POST',
      '/auth/mfa/authenticator/confirm',
      { code: '000000' },
      400,
      WS_A,
    );
    const on = await check(
      'A confirms → recovery codes + a fresh two-step session',
      tA,
      'POST',
      '/auth/mfa/authenticator/confirm',
      { code: await freshCode(aMfa) },
      (r) =>
        r.status === 200 && r.json?.token && r.json?.recoveryCodes?.length === 10
          ? true
          : `status ${r.status}`,
      WS_A,
    );
    const tA2 = on.json?.token;
    tAlive = tA2;
    await check(
      'A’s old session is signed out everywhere',
      tA,
      'GET',
      '/auth/me',
      undefined,
      401,
      WS_A,
    );
    await check('A’s new session works', tA2, 'GET', '/auth/me', undefined, 200, WS_A);
    await check(
      'A sets the workspace policy to ALL',
      tA2,
      'PUT',
      '/security/mfa/policy',
      { policy: 'ALL' },
      (r) => (r.status === 200 && r.json?.policy === 'ALL' ? true : `status ${r.status}`),
      WS_A,
    );
    await check(
      'A Security page lists only A members',
      tA2,
      'GET',
      '/security/mfa',
      undefined,
      noLeak('qa-admin-b', 'qa-viewer-b', 'QA-B'),
      WS_A,
    );
    await check(
      'B Security page shows only B (policy OFF, no A data)',
      tB,
      'GET',
      '/security/mfa',
      undefined,
      (r) =>
        r.status === 200 && r.json?.policy === 'OFF' && !r.text.includes('qa-admin-a')
          ? true
          : `status ${r.status}`,
      WS_B,
    );
    await check(
      'policy ALL: A viewer must now set it up at sign-in',
      null,
      'POST',
      '/auth/login',
      { email: 'qa-viewer-a@qa.test', password: PASS },
      (r) =>
        r.status === 200 && r.json?.mfaRequired === 'enroll' && !r.json?.token
          ? true
          : `status ${r.status}`,
      WS_A,
    );
    await check(
      'policy does not leak: B admin still signs in with a password',
      null,
      'POST',
      '/auth/login',
      { email: 'qa-admin-b@qa.test', password: PASS },
      (r) => (r.status === 200 && r.json?.token ? true : `status ${r.status}`),
      WS_B,
    );
    await check(
      'A cannot turn its own two-step off while the policy requires it',
      tA2,
      'POST',
      '/auth/mfa/disable',
      { password: PASS, code: await freshCode(aMfa) },
      403,
      WS_A,
    );
    await check(
      'new recovery codes with a current code',
      tA2,
      'POST',
      '/auth/mfa/recovery-codes',
      { code: await freshCode(aMfa) },
      (r) =>
        r.status === 200 && r.json?.recoveryCodes?.length === 10 ? true : `status ${r.status}`,
      WS_A,
    );
    await check(
      'A cannot reset a B user (cross-tenant → 404)',
      tA2,
      'POST',
      `/security/mfa/users/${B.users.admin}/reset`,
      { reason: 'cross-tenant attempt' },
      404,
      WS_A,
    );
    await check(
      'A resets its viewer (audited)',
      tA2,
      'POST',
      `/security/mfa/users/${A.users.viewer}/reset`,
      { reason: 'qa: lost phone, identity confirmed' },
      200,
      WS_A,
    );
    await check(
      'A admin cannot read the platform requirement',
      tA2,
      'GET',
      '/security/platform-mfa',
      undefined,
      403,
      WS_A,
    );
    await check(
      'super: platform requirement is on and locked by the server',
      tS,
      'GET',
      '/security/platform-mfa',
      undefined,
      (r) =>
        r.status === 200 && r.json?.required === true && r.json?.lockedByServer === true
          ? true
          : `status ${r.status}`,
      { 'x-workspace-kind': 'admin' },
    );
    await check(
      'super cannot switch it off while the server locks it',
      tS,
      'PUT',
      '/security/platform-mfa',
      { required: false },
      403,
      { 'x-workspace-kind': 'admin' },
    );
    await new Promise((r) => setTimeout(r, 1500)); // audit writes are fire-and-forget
    for (const action of [
      'MFA_ENABLED',
      'MFA_POLICY_CHANGED',
      'MFA_RESET',
      'MFA_RECOVERY_CODES_REGENERATED',
    ]) {
      const a = await call(tS, 'GET', `/platform/audit?limit=50&action=${action}`, undefined, {
        'x-workspace-kind': 'admin',
      });
      results.push({
        section,
        name: `audited: ${action}`,
        method: 'GET',
        path: '/platform/audit',
        status: a.status,
        ok: a.status === 200 && a.text.includes(action),
        why: `no ${action} entry`,
        detail: '',
      });
    }
  }

  sec('10 · expired plan renewed by (simulated) payment → usable again');
  // Runs last: it changes C's subscription.
  const plansRes = await call(tC, 'GET', '/plans');
  const proId = (Array.isArray(plansRes.json) ? plansRes.json : (plansRes.json?.items ?? [])).find(
    (p) => p.code === 'PRO',
  )?.id;
  const renewPay = await check(
    'C starts renewal payment for PRO',
    tC,
    'POST',
    '/payments/initiate',
    { planId: proId, billingCycle: 'MONTHLY' },
    [200, 201],
  );
  const renewTx = pick(renewPay, 'txRef', 'tx_ref', 'payment.txRef');
  await check(
    'C confirms the simulated payment',
    tC,
    'POST',
    `/payments/${renewTx}/confirm`,
    { outcome: 'success' },
    [200, 201],
  );
  await check('C subscription is active again', tC, 'GET', '/subscriptions/me', undefined, (r) =>
    (r.json?.entitlements ?? r.json)?.active === true
      ? true
      : `active=${(r.json?.entitlements ?? r.json)?.active}`,
  );
  await check(
    'C writes work again (create device)',
    tC,
    'POST',
    '/devices',
    {
      deviceCode: 'QA-C-DEV1',
      name: 'QA-C Gate',
      vendor: 'HIKVISION',
      host: '192.0.2.71',
      status: 'STOPPED',
    },
    [200, 201],
  );
  await check(
    'renewing the plan now in use is refused',
    tC,
    'POST',
    '/plan-requests',
    { planId: proId, billingCycle: 'MONTHLY' },
    (r) => (r.status === 400 && /already on/i.test(r.text) ? true : `got ${r.status}`),
  );

  // ── 10 · public organization registration (/register) ─────────────────────
  sec('10 · public organization registration');
  const runId = Date.now().toString(36);
  const regPw = `Qa-${randomBytes(9).toString('base64url')}`;
  const regEmail = `qa-reg-${runId}@qa.test`;
  const regSub = `qa-reg-${runId}`;
  // Each signup comes from its own (signed) client IP so the 5/min limit never trips.
  let regIp = 10;
  const regCall = (body) =>
    call(null, 'POST', '/onboarding/register', body, { __clientIp: `203.0.113.${regIp++}` });
  const regBody = {
    organizationName: `QA Registration ${runId}`,
    businessType: 'Private company',
    industry: 'Manufacturing',
    registrationNumber: 'QA-REG-1',
    website: 'https://qa.example.test',
    orgEmail: 'hello@qa.example.test',
    phone: '+251 11 000 0000',
    country: 'Ethiopia',
    address: 'Bole Road, Addis Ababa, 1000',
    currency: 'ETB',
    subdomain: regSub,
    timezone: 'Africa/Addis_Ababa',
    adminFullName: 'QA Registrant',
    adminEmail: regEmail,
    password: regPw,
  };

  await check(
    'registration status is public + open',
    null,
    'GET',
    '/onboarding/registration-status',
    undefined,
    (r) =>
      r.status === 200 && r.json?.open === true ? true : `got ${r.status} ${r.text.slice(0, 80)}`,
  );

  const linksInLog = () => [...apiLog().matchAll(/verify-email\?token=([A-Za-z0-9_\-%.]+)/g)];
  const linksBefore = linksInLog().length;
  const reg = await regCall(regBody);
  // The dev mailer logs the verification link; take the newest one right away
  // (later test sign-ups log their own links). stdout can lag, so wait up to 5 s.
  let allLinks = linksInLog();
  for (let i = 0; i < 50 && allLinks.length <= linksBefore; i++) {
    await new Promise((r) => setTimeout(r, 100));
    allLinks = linksInLog();
  }
  const verifyToken =
    allLinks.length > linksBefore ? decodeURIComponent(allLinks[allLinks.length - 1][1]) : null;
  results.push({
    section,
    name: 'register: full profile → 200 with the workspace address',
    status: reg.status,
    ok: reg.status === 200 && reg.json?.ok === true && reg.json?.workspace === regSub,
    why: 'expected 200 + workspace',
    detail: reg.text.slice(0, 160),
  });

  const [tRow] = await db.query(
    `SELECT t.id, t.status, t.subdomain, t.timezone, t.business_type, t.industry, t.registration_number,
            t.org_email, t.phone, t.website, t.country, t.address, t.currency
       FROM tenants t WHERE t.subdomain = ? LIMIT 1`,
    [regSub],
  );
  const profileOk =
    !!tRow &&
    tRow.status === 'PENDING' &&
    tRow.timezone === 'Africa/Addis_Ababa' &&
    tRow.business_type === 'Private company' &&
    tRow.industry === 'Manufacturing' &&
    tRow.registration_number === 'QA-REG-1' &&
    tRow.org_email === 'hello@qa.example.test' &&
    tRow.phone === '+251 11 000 0000' &&
    tRow.website === 'https://qa.example.test' &&
    tRow.country === 'Ethiopia' &&
    tRow.address === 'Bole Road, Addis Ababa, 1000' &&
    tRow.currency === 'ETB';
  results.push({
    section,
    name: 'tenant row: PENDING, chosen time zone, every profile field saved',
    status: tRow ? 200 : 0,
    ok: profileOk,
    why: 'profile mismatch',
    detail: JSON.stringify(tRow ?? null).slice(0, 200),
  });

  const [uRow] = await db.query(
    `SELECT u.email_verified_at, o.tenant_id, o.timezone,
            (SELECT GROUP_CONCAT(r.code) FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id) AS roles
       FROM users u JOIN organizations o ON o.id = u.organization_id WHERE u.email = ? LIMIT 1`,
    [regEmail],
  );
  results.push({
    section,
    name: 'admin user: Tenant Admin of the new tenant, unverified, org in chosen zone',
    status: uRow ? 200 : 0,
    ok:
      !!uRow &&
      Number(uRow.tenant_id) === Number(tRow?.id) &&
      uRow.roles === 'TENANT_ADMIN' &&
      uRow.email_verified_at == null &&
      uRow.timezone === 'Africa/Addis_Ababa',
    why: 'user/role mismatch',
    detail: JSON.stringify(uRow ?? null).slice(0, 200),
  });

  await check(
    'duplicate admin email → 400 (nothing created)',
    null,
    'POST',
    '/onboarding/register',
    { ...regBody, subdomain: `${regSub}-x` },
    (r) =>
      r.status === 400 && /already exists/i.test(r.text)
        ? true
        : `got ${r.status} ${r.text.slice(0, 120)}`,
    { __clientIp: `203.0.113.${regIp++}` },
  );
  const [{ n: dupTenants }] = await db.query(
    'SELECT COUNT(*) AS n FROM tenants WHERE subdomain = ?',
    [`${regSub}-x`],
  );
  results.push({
    section,
    name: '…and no tenant row was left behind',
    status: 200,
    ok: Number(dupTenants) === 0,
    why: 'orphan tenant',
    detail: String(dupTenants),
  });

  await check(
    'taken workspace address → 400',
    null,
    'POST',
    '/onboarding/register',
    { ...regBody, adminEmail: `qa-reg2-${runId}@qa.test` },
    (r) =>
      r.status === 400 && /already taken/i.test(r.text)
        ? true
        : `got ${r.status} ${r.text.slice(0, 120)}`,
    { __clientIp: `203.0.113.${regIp++}` },
  );

  const same = await regCall({
    organizationName: regBody.organizationName,
    adminFullName: 'QA Second',
    adminEmail: `qa-reg3-${runId}@qa.test`,
    password: regPw,
  });
  results.push({
    section,
    name: 'same organization name, new email → allowed, address auto-generated',
    status: same.status,
    ok: same.status === 200 && !!same.json?.workspace && same.json.workspace !== regSub,
    why: 'expected 200 + different workspace',
    detail: same.text.slice(0, 160),
  });

  await check(
    'invalid organization email → 400 field error',
    null,
    'POST',
    '/onboarding/register',
    { ...regBody, adminEmail: `qa-reg4-${runId}@qa.test`, subdomain: undefined, orgEmail: 'nope' },
    (r) =>
      r.status === 400 && /orgEmail/.test(r.text)
        ? true
        : `got ${r.status} ${r.text.slice(0, 120)}`,
    { __clientIp: `203.0.113.${regIp++}` },
  );
  await check(
    'unknown time zone → 400',
    null,
    'POST',
    '/onboarding/register',
    {
      ...regBody,
      adminEmail: `qa-reg5-${runId}@qa.test`,
      subdomain: undefined,
      timezone: 'Mars/Olympus',
    },
    (r) =>
      r.status === 400 && /time zone/i.test(r.text)
        ? true
        : `got ${r.status} ${r.text.slice(0, 120)}`,
    { __clientIp: `203.0.113.${regIp++}` },
  );
  await check(
    'short password → 400',
    null,
    'POST',
    '/onboarding/register',
    { ...regBody, adminEmail: `qa-reg6-${runId}@qa.test`, subdomain: undefined, password: 'short' },
    (r) =>
      r.status === 400 && /password/i.test(r.text)
        ? true
        : `got ${r.status} ${r.text.slice(0, 120)}`,
    { __clientIp: `203.0.113.${regIp++}` },
  );
  await check(
    'phone longer than its column → 400',
    null,
    'POST',
    '/onboarding/register',
    {
      ...regBody,
      adminEmail: `qa-reg7-${runId}@qa.test`,
      subdomain: undefined,
      phone: '9'.repeat(51),
    },
    (r) =>
      r.status === 400 && /phone/.test(r.text) ? true : `got ${r.status} ${r.text.slice(0, 120)}`,
    { __clientIp: `203.0.113.${regIp++}` },
  );

  await check(
    'sign-in before verifying email → refused',
    null,
    'POST',
    '/auth/login',
    { email: regEmail, password: regPw },
    (r) =>
      r.status === 403 && /verify your email/i.test(r.text)
        ? true
        : `got ${r.status} ${r.text.slice(0, 120)}`,
    { __clientIp: '203.0.113.200' },
  );

  results.push({
    section,
    name: 'verification link was issued (dev mail log)',
    status: verifyToken ? 200 : 0,
    ok: !!verifyToken,
    why: 'no link in log',
    detail: '',
  });

  if (verifyToken) {
    await check(
      'verify email with the link token → 200',
      null,
      'POST',
      '/onboarding/verify-email',
      { token: verifyToken },
      [200],
    );
    await check(
      'the same link cannot be used twice',
      null,
      'POST',
      '/onboarding/verify-email',
      { token: verifyToken },
      [400],
    );
    const [act] = await db.query(
      'SELECT status, verification_status, verification_method FROM tenants WHERE id = ?',
      [tRow?.id],
    );
    results.push({
      section,
      name: 'tenant is now ACTIVE + VERIFIED (EMAIL)',
      status: 200,
      ok:
        act?.status === 'ACTIVE' &&
        act?.verification_status === 'VERIFIED' &&
        act?.verification_method === 'EMAIL',
      why: 'not activated',
      detail: JSON.stringify(act ?? null),
    });

    const lr = await call(
      null,
      'POST',
      '/auth/login',
      { email: regEmail, password: regPw },
      {
        __clientIp: '203.0.113.201',
        'x-workspace-kind': 'tenant',
        'x-workspace-subdomain': regSub,
      },
    );
    const regTok = lr.json?.accessToken ?? lr.json?.token ?? lr.json?.access_token;
    results.push({
      section,
      name: 'new admin signs in on their own workspace',
      status: lr.status,
      ok: lr.status === 200 && !!regTok,
      why: 'login failed',
      detail: lr.text.slice(0, 160),
    });

    const wsHdr = { 'x-workspace-kind': 'tenant', 'x-workspace-subdomain': regSub };
    const other = await call(
      null,
      'POST',
      '/auth/login',
      { email: regEmail, password: regPw },
      {
        __clientIp: '203.0.113.202',
        'x-workspace-kind': 'admin',
        'x-workspace-subdomain': '',
      },
    );
    results.push({
      section,
      name: 'new admin is refused on the admin sign-in page',
      status: other.status,
      ok: other.status === 401,
      why: 'expected 401',
      detail: other.text.slice(0, 120),
    });

    if (regTok) {
      await check(
        'new admin sees only their own users',
        regTok,
        'GET',
        '/users',
        undefined,
        (r) => {
          const list = r.json?.items ?? r.json?.data ?? r.json ?? [];
          return r.status === 200 &&
            Array.isArray(list) &&
            list.length === 1 &&
            list[0]?.email === regEmail
            ? true
            : `got ${r.status} n=${Array.isArray(list) ? list.length : '?'}`;
        },
        wsHdr,
      );
      if (devAId) {
        await check(
          "tenant A's device is not found for the new tenant",
          regTok,
          'GET',
          `/devices/${devAId}`,
          undefined,
          [404],
          wsHdr,
        );
      }
    }
  }

  // Platform switch: closed registration is refused by the server, not just hidden.
  await db.query(
    "UPDATE platform_settings SET value = 'false' WHERE setting_key = 'public_registration_enabled'",
  );
  try {
    await check(
      'registration status reports closed',
      null,
      'GET',
      '/onboarding/registration-status',
      undefined,
      (r) => (r.json?.open === false ? true : `got ${r.text.slice(0, 80)}`),
    );
    await check(
      'closed registration → 403 REGISTRATION_CLOSED',
      null,
      'POST',
      '/onboarding/register',
      { ...regBody, adminEmail: `qa-reg8-${runId}@qa.test`, subdomain: undefined },
      (r) =>
        r.status === 403 && /REGISTRATION_CLOSED|closed/i.test(r.text)
          ? true
          : `got ${r.status} ${r.text.slice(0, 120)}`,
      { __clientIp: `203.0.113.${regIp++}` },
    );
  } finally {
    await db.query(
      "UPDATE platform_settings SET value = 'true' WHERE setting_key = 'public_registration_enabled'",
    );
  }

  // ── 11 · server-side sign-out (auth_sessions, migration 043) ──────────────
  sec('11 · server-side sign-out');
  {
    const VIEWER = 'qa-viewer-a@qa.test';
    const status = (want) => (r) => (r.status === want ? true : `want ${want}, got ${r.status}`);

    // One sign-in on the central host, handed off to the tenant workspace.
    const central = await login(VIEWER);
    const me = await check('central session works', central, 'GET', '/auth/me', undefined, 200);
    const viewerId = me.json?.id;
    const ho = await check('handoff ticket issued', central, 'POST', '/auth/handoff', {}, (r) =>
      r.status === 200 && r.json?.ticket ? true : `status ${r.status}`,
    );
    const ex = await check(
      'workspace session from the ticket',
      null,
      'POST',
      '/auth/handoff/exchange',
      { ticket: ho.json?.ticket },
      (r) => (r.status === 200 && r.json?.token ? true : `status ${r.status}`),
      WS_A,
    );
    const workspace = ex.json?.token;
    const sidOf = (t) =>
      JSON.parse(Buffer.from(String(t).split('.')[1] ?? '', 'base64url').toString() || '{}').sid;
    results.push({
      section,
      name: 'both tokens carry their own session id',
      method: '-',
      path: '-',
      status: 0,
      ok: !!sidOf(central) && !!sidOf(workspace) && sidOf(central) !== sidOf(workspace),
      why: '',
      detail: '',
    });
    const rows = await db.query(
      'SELECT id, family_id FROM auth_sessions WHERE sid IN (?, ?) ORDER BY id',
      [sidOf(central), sidOf(workspace)],
    );
    const [rootRow, childRow] = Array.isArray(rows[0]) ? rows[0] : rows;
    results.push({
      section,
      name: 'workspace session belongs to the central sign-in (same family)',
      method: 'DB',
      path: 'auth_sessions',
      status: 0,
      ok:
        !!rootRow &&
        !!childRow &&
        rootRow.family_id == null &&
        Number(childRow.family_id) === Number(rootRow.id),
      why: '',
      detail: JSON.stringify({ rootRow, childRow }),
    });

    // A second, independent sign-in (another device).
    const otherDevice = await login(VIEWER);

    await check(
      'sign out in the workspace',
      workspace,
      'POST',
      '/auth/logout',
      undefined,
      200,
      WS_A,
    );
    await check(
      'workspace token refused after sign-out',
      workspace,
      'GET',
      '/auth/me',
      undefined,
      status(401),
      WS_A,
    );
    await check(
      'central token of the same sign-in refused too',
      central,
      'GET',
      '/auth/me',
      undefined,
      status(401),
    );
    await check(
      'handoff with the ended sign-in refused',
      central,
      'POST',
      '/auth/handoff',
      {},
      status(401),
    );
    await check('other device still signed in', otherDevice, 'GET', '/auth/me', undefined, 200);
    await check("another user's session untouched", tB, 'GET', '/auth/me', undefined, 200, WS_B);

    // Ticket issued, then its sign-in ends before it is exchanged → refused.
    const s2 = await login(VIEWER);
    const ho2 = await call(s2, 'POST', '/auth/handoff', {});
    await call(s2, 'POST', '/auth/logout');
    await check(
      'ticket from a sign-in that has ended cannot open a workspace',
      null,
      'POST',
      '/auth/handoff/exchange',
      { ticket: ho2.json?.ticket },
      status(401),
      WS_A,
    );

    // Sign out on all devices.
    const s3 = await login(VIEWER);
    await check('sign out on all devices', s3, 'POST', '/auth/logout-all', undefined, (r) =>
      r.status === 200 && r.json?.ended >= 2 ? true : `got ${r.status} ${r.text.slice(0, 80)}`,
    );
    await check('all-devices: this token refused', s3, 'GET', '/auth/me', undefined, status(401));
    await check(
      'all-devices: other device refused',
      otherDevice,
      'GET',
      '/auth/me',
      undefined,
      status(401),
    );

    // Changing my password keeps this sign-in and ends the others.
    const keep = await login(VIEWER);
    const drop = await login(VIEWER);
    await check(
      'change password',
      keep,
      'POST',
      '/auth/change-password',
      { currentPassword: PASS, newPassword: PASS },
      200,
    );
    await check('password change: this sign-in kept', keep, 'GET', '/auth/me', undefined, 200);
    await check(
      'password change: other sign-in ended',
      drop,
      'GET',
      '/auth/me',
      undefined,
      status(401),
    );

    // An administrator's password reset ends every session of that member.
    if (viewerId) {
      await check(
        'admin resets the member password',
        tAlive,
        'POST',
        `/users/${viewerId}/reset-password`,
        { newPassword: PASS },
        [200, 201],
        WS_A,
      );
      await check(
        'admin reset: member session ended',
        keep,
        'GET',
        '/auth/me',
        undefined,
        status(401),
      );
      await db.query('UPDATE users SET must_change_password = 0 WHERE id = ?', [viewerId]);
    }
  }

  // ── 12 · Your sessions (list / end one / end the others) ───────────────────
  sec('12 · Your sessions');
  {
    const VIEWER = 'qa-viewer-a@qa.test';
    const status = (want) => (r) => (r.status === want ? true : `want ${want}, got ${r.status}`);
    const laptop = await login(VIEWER);
    const phone = await login(VIEWER);
    const tablet = await login(VIEWER);
    const otherUser = await login('qa-viewer-b@qa.test');

    const listed = await check(
      'list your sign-ins',
      laptop,
      'GET',
      '/auth/sessions',
      undefined,
      (r) =>
        r.status === 200 &&
        Array.isArray(r.json?.data) &&
        r.json.data.length >= 3 &&
        r.json.data.filter((x) => x.current).length === 1
          ? true
          : `status ${r.status} ${r.text.slice(0, 120)}`,
    );
    const mine = listed.json?.data ?? [];
    const current = mine.find((x) => x.current);
    await check(
      'the list never shows a session id or token',
      laptop,
      'GET',
      '/auth/sessions',
      undefined,
      (r) => (r.status === 200 && !/"sid"|eyJ/.test(r.text) ? true : 'leaks sid/token'),
    );

    const theirs = await check(
      'another user lists only their own',
      otherUser,
      'GET',
      '/auth/sessions',
      undefined,
      (r) =>
        r.status === 200 && !r.json?.data?.some((x) => mine.some((m) => m.id === x.id))
          ? true
          : `status ${r.status}`,
    );
    const theirId = theirs.json?.data?.[0]?.id;
    await check(
      "cannot end another user's sign-in → 404",
      laptop,
      'POST',
      `/auth/sessions/${theirId}/end`,
      undefined,
      status(404),
    );
    await check('their sign-in still works', otherUser, 'GET', '/auth/me', undefined, 200);
    await check(
      'unknown id → 404',
      laptop,
      'POST',
      '/auth/sessions/999999999/end',
      undefined,
      status(404),
    );
    await check(
      'malformed id → 404',
      laptop,
      'POST',
      '/auth/sessions/1%20OR%201=1/end',
      undefined,
      status(404),
    );
    await check('no token → 401', null, 'GET', '/auth/sessions', undefined, status(401));

    // End one other sign-in (the phone) from the laptop.
    const phoneMe = await call(phone, 'GET', '/auth/sessions');
    const phoneId = phoneMe.json?.data?.find((x) => x.current)?.id;
    await check(
      'end another of your sign-ins',
      laptop,
      'POST',
      `/auth/sessions/${phoneId}/end`,
      undefined,
      200,
    );
    await check('that device is signed out', phone, 'GET', '/auth/me', undefined, status(401));
    await check(
      'ending it again → 404',
      laptop,
      'POST',
      `/auth/sessions/${phoneId}/end`,
      undefined,
      status(404),
    );
    await check('this browser is still signed in', laptop, 'GET', '/auth/me', undefined, 200);

    // Sign out of the others: tablet ends, laptop stays.
    await check(
      'sign out other sign-ins',
      laptop,
      'POST',
      '/auth/sessions/others/end',
      undefined,
      (r) => (r.status === 200 && r.json?.ended >= 1 ? true : `status ${r.status}`),
    );
    await check('others: tablet signed out', tablet, 'GET', '/auth/me', undefined, status(401));
    await check('others: this browser kept', laptop, 'GET', '/auth/me', undefined, 200);
    await check('others: other user untouched', otherUser, 'GET', '/auth/me', undefined, 200);
    await check('only this sign-in is left', laptop, 'GET', '/auth/sessions', undefined, (r) =>
      r.status === 200 && r.json?.data?.length === 1 && r.json.data[0].id === current?.id
        ? true
        : `got ${r.json?.data?.length}`,
    );
    await call(laptop, 'POST', '/auth/logout');
    await call(otherUser, 'POST', '/auth/logout');
  }

  // ── 13 · new sign-in notice (migration 044) ────────────────────────────────
  sec('13 · new sign-in notice');
  {
    const WHO = 'qa-viewer-b@qa.test';
    const UA_PHONE =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1' +
      // A device tag unique to this run (letters only: versions/digits are
      // ignored when devices are compared), so reruns on the same test DB
      // still see a never-used device.
      ` QaRun/${Array.from({ length: 10 }, () => 'abcdefghijklmnopqrstuvwxyz'[Math.floor(Math.random() * 26)]).join('')}`;
    const noticeRe = /\[mail:dev\] Security: New sign-in to your account → qa-viewer-b@qa\.test/g;
    const notices = () => (apiLog().match(noticeRe) ?? []).length;
    const waitForNotices = async (atLeast) => {
      for (let i = 0; i < 50 && notices() < atLeast; i++)
        await new Promise((r) => setTimeout(r, 100));
      return notices();
    };
    const signInAs = (ua, ip) =>
      call(
        null,
        'POST',
        '/auth/login',
        { email: WHO, password: PASS },
        { 'user-agent': ua, __clientIp: ip },
      );

    // Earlier sections already signed this user in from the test client's agent.
    const before = notices();
    const known = await signInAs('node', '198.51.100.30');
    await new Promise((r) => setTimeout(r, 300));
    results.push({
      section,
      name: 'known device: no notice',
      method: 'POST',
      path: '/auth/login',
      status: known.status,
      ok: known.status === 200 && notices() === before,
      why: `notices ${before} → ${notices()}`,
      detail: '',
    });

    const fresh = await signInAs(UA_PHONE, '198.51.100.31');
    const after = await waitForNotices(before + 1);
    results.push({
      section,
      name: 'new device: owner emailed',
      method: 'POST',
      path: '/auth/login',
      status: fresh.status,
      ok: fresh.status === 200 && after === before + 1,
      why: `notices ${before} → ${after}`,
      detail: '',
    });
    const mailLine =
      apiLog()
        .split('\n')
        .reverse()
        .find((l) => /New sign-in|signed in from/.test(l)) ?? '';
    results.push({
      section,
      name: 'the email never carries a token or session id',
      method: '-',
      path: 'mail log',
      status: 0,
      ok: !/eyJ|"sid"/.test(mailLine),
      why: 'token-like text in the notice',
      detail: '',
    });
    await check(
      'new device: marked on Your sessions',
      fresh.json?.token,
      'GET',
      '/auth/sessions',
      undefined,
      (r) =>
        r.status === 200 && r.json?.data?.find((x) => x.current)?.newDevice === true
          ? true
          : `status ${r.status}`,
    );
    const auditRows = await db.query(
      `SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'NEW_DEVICE_SIGN_IN' AND description LIKE ?`,
      [`%${WHO}%`],
    );
    const auditN = Number((Array.isArray(auditRows[0]) ? auditRows[0] : auditRows)[0]?.n ?? 0);
    results.push({
      section,
      name: 'new device: audited',
      method: 'DB',
      path: 'audit_logs',
      status: 0,
      ok: auditN >= 1,
      why: `rows ${auditN}`,
      detail: '',
    });

    const again = await signInAs(
      UA_PHONE.replace('18_1', '18_2').replace('18.1', '18.2'),
      '198.51.100.32',
    );
    await new Promise((r) => setTimeout(r, 300));
    results.push({
      section,
      name: 'same device after an update: no second notice',
      method: 'POST',
      path: '/auth/login',
      status: again.status,
      ok: again.status === 200 && notices() === after,
      why: `notices ${after} → ${notices()}`,
      detail: '',
    });
    for (const t of [known.json?.token, fresh.json?.token, again.json?.token]) {
      if (t) await call(t, 'POST', '/auth/logout');
    }
  }

  // ── 14 · notification bell (security notices, migration 045) ───────────────
  sec('14 · notification bell');
  {
    const status = (want) => (r) => (r.status === want ? true : `want ${want}, got ${r.status}`);
    await db.query(
      "UPDATE users SET security_notices_seen_at = NULL WHERE email = 'qa-viewer-b@qa.test'",
    );
    const b = await login('qa-viewer-b@qa.test'); // known device: not a notice itself
    const a = await login('qa-viewer-a@qa.test');
    const bMe = await call(b, 'GET', '/auth/sessions');
    const bCurrent = bMe.json?.data?.find((x) => x.current)?.id;

    const first = await check(
      'B sees the new-device sign-in from section 13, unread',
      b,
      'GET',
      '/auth/notices',
      undefined,
      (r) =>
        r.status === 200 &&
        r.json?.unread >= 1 &&
        r.json?.data?.some(
          (n) => n.kind === 'NEW_DEVICE_SIGN_IN' && n.unread && /iPhone/.test(n.userAgent ?? ''),
        )
          ? true
          : `status ${r.status} ${r.text.slice(0, 160)}`,
    );
    results.push({
      section,
      name: 'the asking sign-in is never listed',
      method: 'GET',
      path: '/auth/notices',
      status: first.status,
      ok: !first.json?.data?.some((n) => n.id === bCurrent),
      why: '',
      detail: '',
    });
    await check(
      'notices never carry a session id or token',
      b,
      'GET',
      '/auth/notices',
      undefined,
      (r) => (r.status === 200 && !/"sid"|eyJ/.test(r.text) ? true : 'leaks sid/token'),
    );
    await check("A never sees B's notices", a, 'GET', '/auth/notices', undefined, (r) =>
      r.status === 200 && !r.json?.data?.some((n) => first.json?.data?.some((m) => m.id === n.id))
        ? true
        : `status ${r.status}`,
    );
    await check('A marking read does not touch B', a, 'POST', '/auth/notices/seen', undefined, 200);
    await check('B still unread', b, 'GET', '/auth/notices', undefined, (r) =>
      r.status === 200 && r.json?.unread >= 1 ? true : `unread ${r.json?.unread}`,
    );
    await check('B opens the bell', b, 'POST', '/auth/notices/seen', undefined, 200);
    await check('B: all read, notices still listed', b, 'GET', '/auth/notices', undefined, (r) =>
      r.status === 200 &&
      r.json?.unread === 0 &&
      r.json?.data?.length >= 1 &&
      !r.json.data.some((n) => n.unread)
        ? true
        : `unread ${r.json?.unread}`,
    );
    await check('no token → 401', null, 'GET', '/auth/notices', undefined, status(401));
    await check(
      'no token → 401 (mark read)',
      null,
      'POST',
      '/auth/notices/seen',
      undefined,
      status(401),
    );
    await call(a, 'POST', '/auth/logout');
    await call(b, 'POST', '/auth/logout');
  }

  // ── 15 · bell: password events (migration 046) ─────────────────────────────
  sec('15 · bell: password events');
  {
    const status = (want) => (r) => (r.status === want ? true : `want ${want}, got ${r.status}`);
    const VIEWER_B = 'qa-viewer-b@qa.test';
    const eventsOf = (r, kind) => (r.json?.data ?? []).filter((n) => n.kind === kind);
    await db.query(`UPDATE users SET security_notices_seen_at = NOW(6) WHERE email = ?`, [
      VIEWER_B,
    ]);

    const b1 = await login(VIEWER_B);
    const bId = (await call(b1, 'GET', '/auth/me')).json?.id;
    await check(
      'B changes their password',
      b1,
      'POST',
      '/auth/change-password',
      { currentPassword: PASS, newPassword: PASS },
      200,
    );
    await check(
      'listed in the browser that did it, but not unread',
      b1,
      'GET',
      '/auth/notices',
      undefined,
      (r) => {
        const ev = eventsOf(r, 'PASSWORD_CHANGED')[0];
        return r.status === 200 &&
          ev &&
          ev.unread === false &&
          ev.title === 'Your password was changed'
          ? true
          : `got ${JSON.stringify(ev)}`;
      },
    );

    const adminB = await login('qa-admin-b@qa.test');
    await check(
      'B admin resets the member password',
      adminB,
      'POST',
      `/users/${bId}/reset-password`,
      { newPassword: PASS },
      [200, 201],
      WS_B,
    );
    await db.query('UPDATE users SET must_change_password = 0 WHERE id = ?', [bId]);
    const b2 = await login(VIEWER_B);
    const after = await check(
      'the member sees the admin reset, unread',
      b2,
      'GET',
      '/auth/notices',
      undefined,
      (r) => {
        const ev = eventsOf(r, 'ADMIN_PASSWORD_RESET')[0];
        return r.status === 200 && ev && ev.unread === true && ev.byAdmin === true
          ? true
          : `got ${JSON.stringify(ev)}`;
      },
    );
    const resetEv = eventsOf(after, 'ADMIN_PASSWORD_RESET')[0];
    results.push({
      section,
      name: "the admin's IP and browser are not shown to the member",
      method: 'GET',
      path: '/auth/notices',
      status: after.status,
      ok: !!resetEv && resetEv.ip === null && resetEv.userAgent === null,
      why: JSON.stringify(resetEv ?? null),
      detail: '',
    });
    results.push({
      section,
      name: 'events never expose internal ids of the actor sign-in',
      method: 'GET',
      path: '/auth/notices',
      status: after.status,
      ok: !/actorFamilyId|actor_family_id|"sid"|eyJ/.test(after.text),
      why: 'internal field leaked',
      detail: '',
    });
    await check(
      "B admin's own bell does not show the member's events",
      adminB,
      'GET',
      '/auth/notices',
      undefined,
      (r) =>
        r.status === 200 && eventsOf(r, 'ADMIN_PASSWORD_RESET').length === 0 ? true : 'leaked',
    );
    const a = await login('qa-viewer-a@qa.test');
    await check(
      "another tenant's user never sees them",
      a,
      'GET',
      '/auth/notices',
      undefined,
      (r) =>
        r.status === 200 &&
        !(r.json?.data ?? []).some((n) => n.kind?.startsWith('PASSWORD') && n.key === resetEv?.key)
          ? true
          : 'leaked',
    );
    const rows = await db.query(
      `SELECT kind, by_admin, ip_address FROM security_notices WHERE user_id = ? ORDER BY id DESC LIMIT 2`,
      [bId],
    );
    const list = Array.isArray(rows[0]) ? rows[0] : rows;
    results.push({
      section,
      name: 'stored for the member only, admin reset without IP',
      method: 'DB',
      path: 'security_notices',
      status: 0,
      ok:
        list[0]?.kind === 'ADMIN_PASSWORD_RESET' &&
        Number(list[0]?.by_admin) === 1 &&
        list[0]?.ip_address === null &&
        list[1]?.kind === 'PASSWORD_CHANGED',
      why: JSON.stringify(list),
      detail: '',
    });
    for (const t of [b1, b2, adminB, a]) await call(t, 'POST', '/auth/logout');
    await check(
      'ended sign-ins cannot read the bell',
      b2,
      'GET',
      '/auth/notices',
      undefined,
      status(401),
    );
  }

  // ── 16. remember this device ───────────────────────────────────────────────
  {
    sec('16. remember this device');
    // Own browser IP: sign-in is rate limited per IP (10/min).
    const IP = { __clientIp: '198.51.100.16' };
    const email = 'qa-super@qa.test';
    const jwtClaims = (t) => {
      try {
        return JSON.parse(Buffer.from(String(t).split('.')[1], 'base64url').toString('utf8'));
      } catch {
        return {};
      }
    };
    /** Password step (+ code when asked); returns the final response. */
    async function signIn(trust, { remember = false, withCode = true } = {}) {
      const h = { ...IP, ...(trust ? { 'x-device-trust': trust } : {}) };
      let r = await call(
        null,
        'POST',
        '/auth/login',
        remember ? { email, password: PASS, remember: true } : { email, password: PASS },
        h,
      );
      if (r.json?.mfaRequired === 'verify' && withCode) {
        r = await call(
          null,
          'POST',
          '/auth/mfa/verify',
          remember
            ? { challenge: r.json.challenge, code: await freshCode(), remember: true }
            : { challenge: r.json.challenge, code: await freshCode() },
          h,
        );
      }
      return r;
    }

    const first = await signIn(null, { remember: true });
    const device = first.json?.deviceTrust?.token;
    results.push({
      section,
      name: 'code step with "remember" returns a device secret (only once)',
      method: 'POST',
      path: '/auth/mfa/verify',
      status: first.status,
      ok: first.status === 200 && /^[A-Za-z0-9_-]{43}$/.test(device ?? ''),
      why: JSON.stringify(first.json?.deviceTrust ?? null),
      detail: first.status === 200 ? '' : first.text.slice(0, 220),
    });
    const rows = await db.query(
      `SELECT token_hash, with_mfa FROM trusted_devices t JOIN users u ON u.id = t.user_id
        WHERE u.email = ? AND t.revoked_at IS NULL ORDER BY t.id DESC LIMIT 1`,
      [email],
    );
    const row = (Array.isArray(rows[0]) ? rows[0] : rows)[0];
    results.push({
      section,
      name: 'only a hash is stored, marked as two-step',
      method: 'DB',
      path: 'trusted_devices',
      status: 0,
      ok: !!row && Number(row.with_mfa) === 1 && row.token_hash !== device && row.token_hash.length === 64,
      why: JSON.stringify(row ?? null),
      detail: '',
    });

    const skipped = await check(
      'remembered device: password alone gives a two-step session',
      null,
      'POST',
      '/auth/login',
      { email, password: PASS },
      (r) =>
        r.status === 200 && r.json?.token && !r.json?.mfaRequired && jwtClaims(r.json.token).mfa === true
          ? true
          : `status ${r.status} ${r.json?.mfaRequired ?? ''}`,
      { ...IP, 'x-device-trust': device },
    );
    const tTrusted = skipped.json?.token;
    await check(
      'remembered device: the password is still checked',
      null,
      'POST',
      '/auth/login',
      { email, password: 'wrong-password' },
      401,
      { ...IP, 'x-device-trust': device },
    );
    await check(
      'a made-up secret still asks for the code',
      null,
      'POST',
      '/auth/login',
      { email, password: PASS },
      (r) => (r.json?.mfaRequired === 'verify' ? true : `got ${r.status}`),
      { ...IP, 'x-device-trust': 'Z'.repeat(43) },
    );
    const listed = await check(
      'listed on "Your sessions", marked as this browser',
      tTrusted,
      'GET',
      '/auth/trusted-devices',
      undefined,
      (r) =>
        r.status === 200 && (r.json?.data ?? []).some((d) => d.thisDevice && d.withMfa)
          ? true
          : 'not listed',
      { 'x-device-trust': device },
    );
    const deviceId = (listed.json?.data ?? []).find((d) => d.thisDevice)?.id;
    results.push({
      section,
      name: 'the list never exposes the secret or its hash',
      method: 'GET',
      path: '/auth/trusted-devices',
      status: listed.status,
      ok: !listed.text.includes(device) && !/token_hash|tokenHash|[0-9a-f]{64}/.test(listed.text),
      why: 'secret leaked',
      detail: '',
    });
    const other = await login('qa-viewer-a@qa.test');
    await check(
      "another account cannot see or forget it",
      other,
      'GET',
      '/auth/trusted-devices',
      undefined,
      (r) =>
        r.status === 200 && !(r.json?.data ?? []).some((d) => d.id === deviceId) ? true : 'leaked',
    );
    await check(
      "another account's forget → 404",
      other,
      'POST',
      `/auth/trusted-devices/${deviceId}/forget`,
      undefined,
      404,
    );
    await call(other, 'POST', '/auth/logout');
    await check('forget it', tTrusted, 'POST', `/auth/trusted-devices/${deviceId}/forget`, undefined, 200);
    await check(
      'forgotten: the code is asked again',
      null,
      'POST',
      '/auth/login',
      { email, password: PASS },
      (r) => (r.json?.mfaRequired === 'verify' ? true : `got ${r.status}`),
      { ...IP, 'x-device-trust': device },
    );

    // Remember again, then "sign out everywhere" forgets it too.
    const again = await signIn(null, { remember: true });
    const device2 = again.json?.deviceTrust?.token;
    await call(again.json?.token, 'POST', '/auth/logout-all');
    await check(
      'sign out everywhere forgets remembered devices',
      null,
      'POST',
      '/auth/login',
      { email, password: PASS },
      (r) => (r.json?.mfaRequired === 'verify' ? true : `got ${r.status}`),
      { ...IP, 'x-device-trust': device2 ?? '' },
    );
    await check(
      'not remembered unless asked',
      null,
      'POST',
      '/auth/login',
      { email, password: PASS },
      (r) => (r.json?.mfaRequired === 'verify' && !r.json?.deviceTrust ? true : `got ${r.status}`),
      IP,
    );
  }

  // ── 17. sliding sessions ───────────────────────────────────────────────────
  {
    sec('17. sliding sessions');
    const jwt = (t) => {
      try {
        return JSON.parse(Buffer.from(String(t).split('.')[1], 'base64url').toString('utf8'));
      } catch {
        return {};
      }
    };
    const t1 = await login('qa-admin-c@qa.test');
    const c1 = jwt(t1);
    results.push({
      section,
      name: 'a sign-in token lives for the idle limit (30 min)',
      method: 'POST',
      path: '/auth/login',
      status: 200,
      ok: c1.exp - c1.iat === 1800,
      why: `exp-iat = ${c1.exp - c1.iat}`,
      detail: '',
    });
    await check('refresh without a session → 401', null, 'POST', '/auth/refresh', undefined, 401);
    const r1 = await check(
      'refresh renews the same session',
      t1,
      'POST',
      '/auth/refresh',
      undefined,
      (r) =>
        r.status === 200 && jwt(r.json?.token).sid === c1.sid && r.json?.expiresIn > 1790
          ? true
          : `status ${r.status}`,
    );
    const t2 = r1.json?.token;
    await check('the renewed token works', t2, 'GET', '/auth/me', undefined, 200);
    const rows = await db.query(
      'SELECT TIMESTAMPDIFF(SECOND, NOW(6), expires_at) AS left_s FROM auth_sessions WHERE sid = ?',
      [c1.sid],
    );
    const left = Number((Array.isArray(rows[0]) ? rows[0] : rows)[0]?.left_s);
    results.push({
      section,
      name: 'the server-side session was extended',
      method: 'DB',
      path: 'auth_sessions',
      status: 0,
      ok: left > 1780 && left <= 1800,
      why: `seconds left ${left}`,
      detail: '',
    });
    // 5 minutes left of the 7-day maximum: renewal is capped there.
    await db.query(
      'UPDATE auth_sessions SET created_at = NOW(6) - INTERVAL 604500 SECOND WHERE sid = ?',
      [c1.sid],
    );
    await check(
      'never renewed past 7 days from the sign-in',
      t2,
      'POST',
      '/auth/refresh',
      undefined,
      (r) => (r.status === 200 && r.json?.expiresIn <= 300 ? true : `expiresIn ${r.json?.expiresIn}`),
    );
    await db.query(
      'UPDATE auth_sessions SET created_at = NOW(6) - INTERVAL 604801 SECOND WHERE sid = ?',
      [c1.sid],
    );
    await check('past the maximum → refused', t2, 'POST', '/auth/refresh', undefined, 401);
    const t3 = await login('qa-admin-c@qa.test');
    await call(t3, 'POST', '/auth/logout');
    await check('an ended session cannot be renewed', t3, 'POST', '/auth/refresh', undefined, 401);
  }

  // ── 18. platform admin turns off their own two-step (opt-out) ──────────────
  {
    sec('18. platform admin two-step opt-out');
    const IP = { __clientIp: '198.51.100.18' };
    const email = 'qa-super@qa.test';
    const jwt = (t) => {
      try {
        return JSON.parse(Buffer.from(String(t).split('.')[1], 'base64url').toString('utf8'));
      } catch {
        return {};
      }
    };
    const t1 = await login(email);
    await check(
      'required for platform admins, but they may turn off their own',
      t1,
      'GET',
      '/auth/mfa/status',
      undefined,
      (r) =>
        r.status === 200 && r.json?.requiredBy === 'platform' && r.json?.canDisable === true
          ? true
          : JSON.stringify(r.json),
    );
    const off = await check(
      'turn off own two-step → a new session without two-step',
      t1,
      'POST',
      '/auth/mfa/disable',
      { password: PASS, code: await freshCode() },
      (r) => (r.status === 200 && r.json?.token && !jwt(r.json.token).mfa ? true : `status ${r.status}`),
      IP,
    );
    const t2 = off.json?.token;
    await check('that session works (opted out)', t2, 'GET', '/auth/me', undefined, 200);
    await check('the old session was ended', t1, 'GET', '/auth/me', undefined, 401);
    await check(
      'Platform → Settings shows the opt-out',
      t2,
      'GET',
      '/security/platform-mfa',
      undefined,
      (r) =>
        r.status === 200 &&
        r.json?.required === true &&
        (r.json?.admins ?? []).some((a) => a.email === email && a.optedOut && !a.mfaEnabled)
          ? true
          : JSON.stringify(r.json?.admins ?? r.json),
    );
    const pw = await check(
      'password alone now signs in',
      null,
      'POST',
      '/auth/login',
      { email, password: PASS },
      (r) => (r.status === 200 && r.json?.token && !r.json?.mfaRequired ? true : JSON.stringify(r.json)),
      IP,
    );
    await check(
      'without two-step it cannot change two-step settings',
      pw.json?.token,
      'PUT',
      '/security/platform-mfa',
      { required: false },
      403,
    );
    const rows = await db.query(
      'SELECT mfa_opted_out_at FROM users WHERE email = ?',
      [email],
    );
    results.push({
      section,
      name: 'stored on the account only',
      method: 'DB',
      path: 'users',
      status: 0,
      ok: !!(Array.isArray(rows[0]) ? rows[0] : rows)[0]?.mfa_opted_out_at,
      why: 'mfa_opted_out_at not set',
      detail: '',
    });
    await check(
      'tenant members still follow their workspace policy',
      await login('qa-viewer-a@qa.test'),
      'GET',
      '/auth/mfa/status',
      undefined,
      (r) =>
        r.status === 200 && r.json?.optedOut === false && r.json?.isPlatform === false
          ? true
          : JSON.stringify(r.json),
    );
    // Turning it on again ends the opt-out: the code is asked again.
    const start = await call(pw.json?.token, 'POST', '/auth/mfa/authenticator/start', {});
    mfa.secret = start.json?.secret;
    mfa.lastStep = 0;
    await check(
      'turn it on again',
      pw.json?.token,
      'POST',
      '/auth/mfa/authenticator/confirm',
      { code: await freshCode() },
      (r) => (r.status === 200 && jwt(r.json?.token).mfa === true ? true : `status ${r.status}`),
    );
    await check(
      'opt-out ended: the code is asked again',
      null,
      'POST',
      '/auth/login',
      { email, password: PASS },
      (r) => (r.json?.mfaRequired === 'verify' ? true : JSON.stringify(r.json)),
      IP,
    );
  }

  return results;
}

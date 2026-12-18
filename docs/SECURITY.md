# Security Architecture

## 1. Security Goals

Protect:

- device credentials;
- integration credentials;
- employee identifiers;
- attendance history;
- administrative actions;
- external integration trust.

Attendance data may affect payroll and compliance, so integrity and auditability are primary goals.

---

## 2. Network Segmentation

Recommended:

```text
Biometric Device VLAN
        ↓
Firewall
        ↓
Collector / Integration Network
        ↓
Internal Platform Network
        ↓
Database / Kafka / Redis
```

Devices must not directly access:

- MySQL;
- Redis;
- Kafka;
- HRMS database;
- payroll database.

---

## 3. Secrets

Never store plaintext device credentials in MySQL.

Store:

```text
secret_reference = vault://attendance/prod/devices/DEV-123
```

Support an abstraction over:

- HashiCorp Vault;
- AWS Secrets Manager;
- Azure Key Vault;
- GCP Secret Manager.

Local development may use a safe local provider.

Never log:

- passwords;
- tokens;
- HMAC secrets;
- communication keys;
- session IDs.

---

## 4. Authentication

### Human/admin users

Prefer OIDC. Current implementation (password + JWT):

- **Workspace sign-in pages.** A tenant's page (`{tenant}.<root>`) accepts only
  that tenant's own users; the admin page (`admin.<root>`) only platform admins;
  the central page (`auth.<root>`) everyone, then routes them. A refused account
  gets the same `401 Invalid email or password.` as a wrong password (checked before
  status/verification, so nothing is revealed); the reason is audited
  (`LOGIN_FAILED … may not sign in on the … sign-in page`). Unknown emails run a
  full scrypt check against a dummy hash (no timing shortcut).
- **Two-step verification (TOTP, RFC 6238).** The password step returns a
  single-use 5-minute challenge, never a session. Setup shows a QR code (rendered
  locally, the secret never leaves the browser/API) plus the key for manual entry;
  the secret is AES-256-GCM encrypted with `MFA_ENCRYPTION_KEY`; 10 one-time
  recovery codes are shown once (only SHA-256 hashes stored). Each code is accepted
  once (last used step stored); a challenge dies after 5 wrong codes; **10
  consecutive wrong codes lock the account's second step for 15 minutes**
  (`MFA_LOCKED`); code endpoints are rate limited per client IP.
  - **Who must use it.** Platform admins: platform setting (Platform → Settings),
    **off by default in every environment** (migration 049 turned the untouched
    041 default off; a value an admin already chose is kept). While it is on,
    platform sessions without the `mfa` claim are refused per request.
    `PLATFORM_MFA_REQUIRED=true` is a server floor that locks it on; production no
    longer forces it.
    **Personal opt-out** (migration 048, `users.mfa_opted_out_at`): a platform
    admin may turn off their *own* two-step on My account → Security (password +
    current code), even in production and while the requirement is on.
    - That account alone is exempt from the platform requirement: no code at
      sign-in, no forced setup, and its password-only sessions are accepted.
      Other platform admins are unaffected, and a workspace policy is never
      overridden.
    - The opt-out is audited (`MFA_DISABLED`, "opted out"), emailed, shown in
      the bell, and shown as "Turned off (opted out)" in Platform → Settings.
    - Turning two-step on again, or an admin reset, ends the opt-out.
    - An opted-out admin can't change two-step settings for others (step-up
      needs a two-step session).

    Workspaces: Security page policy `OFF` /
    `ADMINS` (holders of user/role/security/integration management permissions) /
    `ALL`, enforced at the member's next sign-in.
  - **Self-service** (account menu → Two-step sign-in): set up, replace the
    authenticator (needs a current code; the new secret stays pending until
    confirmed), regenerate recovery codes (needs an authenticator code), turn off
    (password + code; refused while policy requires it). Every change revokes the
    user's other sessions (`sessions_valid_after`), is audited and sends a security
    email.
  - **Admin reset** (Security page, `security.reset_mfa`; changing the policy is
    `security.edit_policy`, viewing `security.view`): needs a reason, the
    admin's own session must have passed two-step (`MFA_STEP_UP_REQUIRED`),
    never self, cross-tenant → 404. The user re-enrolls at next sign-in.
  - **Break-glass** (lost phone + no codes for a platform admin): an operator with
    database access runs `pnpm --filter @attendance/database mfa:reset <email>
    --reason "…"` (audited `MFA_RESET`) after verifying the person out of band.
  - Not implemented: "remember this device", WebAuthn/passkeys, SMS (deliberately).
- **Tenant workspaces for platform admins** are entered only through the audited
  workspace switcher: the session minted from the handoff ticket is bound to that
  workspace (`ws` claim); anything else on a tenant host is `403
  WORKSPACE_SWITCH_REQUIRED`.
- **Server-side sessions** (`auth_sessions`, migration 043). Every JWT carries a
  random `sid` that must match a live row for the token's user. A missing,
  unknown, revoked or expired `sid`, or a DB error, gets 401 (fails closed).
  A sign-in is a *family*: the central session plus the workspace sessions opened
  from it through handoff tickets (`family_id` → root). Revocation rules:
  - Sign out (`POST /auth/logout`) ends the whole family on every host, but no
    other device.
  - `POST /auth/logout-all` ends every session of the user.
  - A password change keeps the current family and ends all others.
  - Self-service reset, admin reset and MFA reset/turn-off end every session.
    The `sessions_valid_after` cutoff is still applied as well.
  - A handoff ticket whose sign-in has since ended cannot open a workspace.
  - **Your sessions** (`/account/sessions`): `GET /auth/sessions` lists the
    caller's own live sign-ins. It shows device (User-Agent), IP and times, never
    a `sid`. `POST /auth/sessions/:id/end` ends one of them; another user's id or
    an unknown id gets 404. `POST /auth/sessions/others/end` ends all but the
    current one. Both are audited as `SESSION_ENDED` / `LOGOUT_OTHERS`. The
    dashboard proxy forwards the browser's User-Agent. It is display-only and
    unsigned.
  - **New sign-in notice** (migration 044). After a password sign-in (including
    the two-step step), the owner is emailed "New sign-in to your account" if
    the device is new to the account. The device is identified by its
    User-Agent with version numbers removed. The email names the device and IP
    and never includes a link, token or session id. The sign-in is flagged
    `new_device`, shown as "New device" on Your sessions, and audited as
    `NEW_DEVICE_SIGN_IN`.
    - No email is sent for the account's first sign-in on record, for
      handoffs, or for session reissues.
    - A failed device lookup sends nothing and never blocks the sign-in.
    - The User-Agent is the client's own claim, so this is a courtesy notice,
      not a control.
  - **Notification bell** (migration 045). `GET /auth/notices` lists the
    caller's own new-device sign-ins (the asking sign-in excluded), each marked
    still signed in or signed out, plus an unread count. `POST
    /auth/notices/seen` stamps `users.security_notices_seen_at`, so read state
    is the same in every browser. Notices age out with their session rows.
  - **Account change events** (migration 046, `security_notices`). These are
    added to the bell for the affected user:
    - password changed, reset by email, or reset by an administrator;
    - two-step sign-in turned on, turned off, authenticator replaced, new or
      used recovery codes, locked after wrong codes, or reset by an
      administrator.
    Titles are fixed on the server, and unknown kinds are never shown. An
    administrator's IP and browser are never stored on the member's event;
    they stay only in the audit log. An event made from the asking sign-in is
    listed but not unread. When a two-step change issues a new session, the
    event moves to that session (`actor_family_id`), so the browser that made
    the change doesn't see it as unread. Writing an event never throws.
    Events older than 90 days are deleted by the daily cleanup.
  - **Remember this device** (migration 047, `trusted_devices`). A "Remember
    this device for 30 days" box on the sign-in form (`remember: true` on
    `/auth/login`, `/auth/mfa/verify` and `/auth/mfa/enroll/confirm`).
    - The API makes a random 32-byte secret and stores only its SHA-256. The
      secret is returned once as `deviceTrust` in the sign-in response.
    - The dashboard proxy removes `deviceTrust` from the body before the
      browser sees it. It stores the secret in an HttpOnly, SameSite=Lax cookie
      `device_trust`: Path `/api/auth`, Secure on HTTPS, shared on the
      workspace root domain (host-only on localhost). Up to 5 secrets are kept,
      one per account, newest first.
    - The proxy sends the cookie to the API as `x-device-trust` on `/auth/*`
      calls only.
    - A live match for the signing-in account means the sign-in is never
      flagged as a new device. If the device was remembered on a two-step
      sign-in (`with_mfa`) and the account has two-step on, the code is
      skipped. The session then counts as two-step (`mfa`), and the audit log
      records "remembered device".
    - The password is always checked. An account that must still set up two-step
      always does, and a secret from another account in the same browser never
      matches.
    - A failed lookup counts as "not remembered".
    - Trust lasts 30 days from the day it was ticked and is not renewed on use.
    - Every "end all sessions" path forgets all of the user's devices:
      sign out everywhere, sign out other sign-ins, password change, reset or
      admin reset, and two-step changes or reset.
    - Your sessions lists the user's own devices (`GET /auth/trusted-devices`),
      marking this browser's, and never shows the secret or its hash. Users can
      forget one (`POST /auth/trusted-devices/:id/forget`; another user's id
      gets 404) or all (`POST /auth/trusted-devices/forget-all`). Forgetting is
      audited as `DEVICE_FORGOTTEN`, remembering as `DEVICE_REMEMBERED`.
    - Rows are deleted 7 days after they expire or are forgotten.
  - **Sliding sessions.** Two settings control session length:
    `SESSION_IDLE_TIMEOUT_SECONDS` (default 1800, 30 minutes) and
    `SESSION_MAX_LIFETIME_SECONDS` (default 604800, 7 days).
    `JWT_EXPIRES_IN_SECONDS` is no longer used.
    - A token, and its `auth_sessions` row, lasts for the idle limit.
    - While the user is active, the dashboard calls `POST /auth/refresh`. It
      only counts real input in any tab of the host (mouse, keys, touch,
      scroll), never background polling, and calls at most once a minute.
    - The refresh moves the session's `expires_at` to `min(now + idle, sign-in
      start + max)`. It also extends the sign-in's root row, so workspace
      switches keep working. It never shortens a session and never revives an
      ended or expired one.
    - The refresh returns a new token for the same `sid`, with the same
      workspace and two-step state. A session that has ended, or has reached
      the maximum, gets 401.
    - Workspace sessions opened by a handoff are also capped at the sign-in
      start plus the maximum.
    - `/auth/refresh` is allowed during impersonation because it changes no
      tenant data.
    - The dashboard warns 2 minutes before an idle sign-out ("Stay signed in")
      and before the maximum. When the session ends, it clears the token and
      shows the reason on the sign-in page.
  `last_seen_at` is written at most once a minute. A daily runner
  (`SESSION_CLEANUP_INTERVAL_MS`) deletes rows that expired more than 7 days ago.

### Dashboard proxy → API trust boundary

The dashboard's `/api` proxy derives the workspace from the Host header and the
browser IP from the edge (`CLIENT_IP_HEADER`, rightmost `X-Forwarded-For` entry),
and signs both with `PROXY_SHARED_SECRET` (HMAC-SHA256, 60 s freshness). The API
verifies on every request (`onRequest` hook) and strips any workspace / client-IP
header it cannot verify, so a caller that reaches the API directly cannot claim a
workspace or an IP. Rate limits and audit IPs use the verified browser IP, never a
client-sent `X-Forwarded-For`. In production a platform admin request with no
verified workspace is confined to the admin's own tenant (as on the admin host).
Still keep the API on a private network reachable only by the dashboard server.

### Machine-to-machine

Prefer OAuth2 client credentials.

### Legacy clients

API keys may be supported with:

- strict scope;
- rotation;
- rate limits;
- audit.

### Public organization registration (`/register`)

- `POST /api/v1/register` is public, rate-limited (5/min per client IP) and honours the
  platform setting `public_registration_enabled`; when it is `'false'` the endpoint returns
  `403 REGISTRATION_CLOSED`. `GET /api/v1/registration-status` (public) exposes only `{open}`.
- Creates tenant (PENDING) + root org + user + TENANT_ADMIN in one transaction. Sign-in is
  refused until the emailed verification token (single-use, 24 h) is redeemed, which
  activates the tenant (ACTIVE / VERIFIED / EMAIL).
- Administrator email and workspace address are unique (`uq_users_email`,
  `uq_tenant_subdomain`); races are mapped to a friendly 400 and the transaction rolls back
  (no orphan tenant). Organization names may repeat by design.
- Profile fields are capped at the `tenants` column widths; the time zone must be a valid IANA
  zone. The public form shares its field components and validators with the platform-admin
  Provision Tenant wizard (`components/tenant-form`, `lib/tenant-form-validation`).
- Covered by `apps/api/src/__tests__/registration.spec.ts` and access-matrix section 10.

---

## 5. Authorization

Suggested roles:

```text
SUPER_ADMIN
ORGANIZATION_ADMIN
DEVICE_ADMIN
OPERATOR
INTEGRATION_ADMIN
AUDITOR
READ_ONLY
```

Authorization is enforced in backend services.

Frontend hiding is not authorization.

---

## 6. Outbound Webhook Security

Support:

- HMAC SHA-256 signatures;
- OAuth2 client credentials;
- bearer token for controlled legacy systems;
- optional mTLS.

Recommended headers:

```text
X-Attendance-Event-Id
X-Attendance-Timestamp
X-Attendance-Signature
```

Signature input should include:

- timestamp;
- event ID;
- exact request body.

Consumers should reject:

- old timestamps outside tolerance;
- invalid signatures;
- duplicate event IDs when already processed.

---

## 7. Input Validation

Treat all vendor/device payloads as hostile/untrusted.

Use schema validation for:

- APIs;
- Kafka events;
- push-device endpoints;
- webhook configuration;
- adapter payload conversion.

Enforce:

- maximum body sizes;
- timeouts;
- safe JSON parsing;
- allowlisted enum transformations.

---

## 8. API Security

Apply:

- TLS;
- security headers;
- CORS allowlist;
- rate limiting;
- authentication;
- authorization;
- request validation;
- structured error handling.

Use CSRF protection where cookie-authenticated browser actions require it.

---

## 9. Biometric Privacy

Do not centralize biometric templates unless a later explicit requirement demands it.

The attendance platform normally stores only:

```text
employee_id
verification_type
device
timestamp
result/event
```

Avoid:

- face templates;
- fingerprint templates;
- palm templates.

---

## 10. Audit

Audit at minimum:

- device create/update/delete;
- credential rotation;
- mapping changes;
- manual sync/replay;
- clock changes;
- integration create/update/disable;
- delivery replay;
- attendance reprocessing;
- manual attendance modification;
- authentication failures.

Audit fields:

- actor;
- action;
- resource;
- timestamp;
- IP;
- correlation ID;
- before/after safe values.

Redact secrets.

---

## 11. Logging

Use structured logging.

Safe example:

```json
{
  "level": "error",
  "service": "hikvision-connector",
  "deviceId": "DEV-123",
  "correlationId": "corr-...",
  "errorCode": "DEVICE_TIMEOUT",
  "message": "Device connection timed out"
}
```

Never include sensitive payloads by default.

---

## 12. Supply Chain

CI should include:

- dependency audit;
- SAST;
- secret scanning;
- container scanning;
- lockfile enforcement.

Production images should:

- run non-root where possible;
- use minimal base images;
- pin major dependencies/images;
- avoid development tooling.

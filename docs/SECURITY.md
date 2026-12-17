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
  - **Who must use it.** Platform admins: platform setting (Platform → Settings,
    default on); `PLATFORM_MFA_REQUIRED=true` is a server floor that locks it on and
    production refuses an explicit `false`. Platform sessions without the `mfa`
    claim are refused per request. Workspaces: Security page policy `OFF` /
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

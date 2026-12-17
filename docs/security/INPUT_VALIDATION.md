# Input Validation — current state, pilot & standardization proposal (SEC-8)

## 1. Current state (measured)
- **No global `ValidationPipe`** — `main.ts` registers only a logging interceptor + exception filter.
- **DTOs are Swagger-only** — classes with `@ApiProperty`/`@ApiPropertyOptional` but **no `class-validator` decorators** (`@IsString`, `@IsUrl`, …), so they do not validate at runtime.
- **`zod` is not used in the API** (it is used in `@attendance/config` for env).
- Validation is **manual, scattered, inconsistent** — each handler/service does its own `BadRequestException` checks, and some untrusted inputs are typed `any` and read directly.

## 2. Why not just add a global ValidationPipe
Turning on NestJS's `ValidationPipe` (class-validator) would do **nothing** without decorators on every DTO, and adding `whitelist`/`forbidNonWhitelisted` could **reject requests the API currently accepts** (every optional/extra field would need a decorator first). That is a large, behavior-changing refactor across ~14 DTO files — **not a smallest-safe change**, and exactly why the audit flagged SEC-8 as "propose first."

## 3. Pilot delivered (2026-12-09) — highest-risk input first
The worst unvalidated surface is the **public, unauthenticated** `POST /punches/push/hikvision` (`handleHikvisionPush`), which took `payload: any` and did `JSON.parse(payload)` unguarded.
- **Fixed** (`punches.service.ts`): parse inside try/catch (a malformed JSON string body used to throw → **unhandled 500 / DoS**), require an object shape before reading fields, and coerce the vendor id to a string (a JSON number would break `.padStart`). Valid device payloads are unaffected — invalid input now resolves cleanly to `{received:false}`.
- Also now rate-limited (SEC-7, 240/min/IP).
- **Tests:** `apps/api/src/__tests__/punches.push.spec.ts` (3) — malformed JSON, non-object payloads, and the valid-shape path. API tests + lint green.

## 4. Standardization — rollout IN PROGRESS (2026-12-09)
The **zod-based request-validation standard is now established** and the highest-risk tier is converted:
1. **`zod` added to `apps/api`** (`^3.24.2`, the monorepo version).
2. **Reusable `ZodValidationPipe`** + `zodBody(schema)` / `zodQuery(schema)` helpers in `modules/common/zod-validation.pipe.ts` — validate at the HTTP boundary, return a clean **400 with field-level detail**, and narrow to a typed value. Tests: `zod-validation.spec.ts` (7).
3. **Auth tier converted** (`modules/auth`): `POST /auth/login`, `/auth/change-password`, `/auth/handoff/exchange` → `@Body(zodBody(Schema))` with `.strict()` schemas in `dto/auth.schema.ts` (email format, password presence, newPassword min-8, non-empty ticket, reject unknown keys). Manual null checks removed. DTO classes kept for Swagger.
4. **Registration/onboarding tier converted** (`modules/registration`, all public): `register`, `verify-email`, `resend-verification`, `forgot-password`, `reset-password`, `accept-invite` → schemas in `dto/registration.schema.ts`. The rich `RegisterSchema` mirrors the service's `require*` rules (non-empty ≤255, email format, password ≥8) and strips unknown keys; the token/email bodies are `.strict()`. Manual `?? ''` fallbacks replaced. `provision` (authenticated) left for the tenant-write pass.
5. **Tenant-write tier — integrations + devices.**
   - **integrations** (`POST /integrations`, `PUT /:id`): `Create/UpdateIntegrationSchema` — lenient to match the service (only `name` required on create; `endpointUrl` optional because the guided wizard creates before it's known; signing-mode/status/target enums validated when present; numeric coerce; strip).
   - **devices** (`POST /devices`, `PATCH /:id`): `Create/UpdateDeviceSchema` — `deviceCode`/`name`/`vendor` required on create; **vendor is case-insensitive enum** (uppercased, typo'd vendors rejected); `port` coerced; `useHttps` kept strictly boolean (no `"false"`→true coercion); `organizationId` number|string. The `probe` endpoints were left (different field needs).
   - **mappings** (`POST /mappings`, `PATCH /:id`, `POST /bulk/validate`, `POST /bulk/import`): `Create/UpdateMappingSchema` (externalEmployeeId + vendorUserId required; status enum; deviceId coerce). The **bulk** endpoints validate the **envelope only** (`rows` = array of objects, reject non-array/missing) — per-row validation stays the service's job so it keeps returning row-level issues, not a 400. The envelope also enforces a **row-count cap** (`MAX_BULK_IMPORT_ROWS = 50_000`) as a DoS guard — see §6.
   - **plans / subscriptions / plan-requests** (8 admin write endpoints): `dto/plans.schema.ts` — `PlanSchema` (type/enum/coerce, lenient), `AssignSubscriptionSchema` (billingCycle enum + nested overrides), `ExtendSubscriptionSchema` (days positive int), `CreatePlanRequestSchema`, and shared `Comment`/`Message` note bodies (`.strict()`). Admin-gated, so lenient-but-typed.
6. Earlier **pilot** (§3): the public Hikvision push endpoint hardened.

**Validated now: full public/unauthenticated surface + auth + 4 tenant-write modules (integrations, devices, mappings, plans).** API 321/321 tests + lint green after each tier. Schema cases in `zod-validation.spec.ts`.

### The pattern (apply to remaining modules, one PR each)
```ts
// dto/<name>.schema.ts
export const CreateFooSchema = z.object({ … }).strict();
export type CreateFooInput = z.infer<typeof CreateFooSchema>;
// controller
create(@Body(zodBody(CreateFooSchema)) dto: CreateFooDto) { … }
```
Keep the `@ApiProperty` DTO as the Swagger annotation; the pipe validates + narrows.

## 5. Rollout COMPLETE (2026-12-09) — 100% of write endpoints
Every `@Body()` endpoint across the API (40 total) is now validated **except two deliberate exceptions**:
- **`POST /punches/push/hikvision`** — hardened in the service (defensive JSON parse + object guard; §3). A strict pipe would change its always-200 `{received:false}` semantics, so validation stays at the service layer.
- **`POST /payments/webhook/:provider`** — provider-specific, no-op while simulated; left intentionally loose so real gateway webhooks aren't rejected later.

**Modules converted** (one `dto/*.schema.ts` + `@Body(zodBody(...))` each): auth, registration, integrations, devices, mappings, plans, subscriptions, plan-requests, roles, users, registry (organizations/tenants/tenant-profile), tenant-management, activation-codes, payments (initiate/confirm), platform, punches (manual-sync/ingest), recovery. All use the shared `ZodValidationPipe` with the safe principle: **optional fields, validate type/format/enum/range when present, strip unknown keys** → no valid request is newly rejected.

**Verified:** API **325/325 tests** + lint + typecheck green after the full sweep; 27 schema/pipe cases in `zod-validation.spec.ts`. A global pipe backstop is no longer necessary (coverage is complete), though it could still be added later.

## 6. Hardening follow-ups — DONE (2026-12-09)

- **Bulk-import row-count cap.** `MAX_BULK_IMPORT_ROWS = 50_000` in `mappings/dto/mapping.schema.ts`; `BulkValidateSchema`/`BulkImportSchema` now `.max()` the `rows` array → a flood payload is a clean 400, not an OOM. 50k is far above any realistic enterprise import (the 25 MB Fastify body limit already caps raw payload at ~125k small rows) while bounding the full-table-scan + per-row loop. Row **content** validation is still the service's job (per-row issues, not a 400).
- **`zodQuery` on the whole-object `GET` bindings** (query tier). Applied to the three endpoints that bind the entire query object: `GET /punches` (`PunchQuerySchema`), `GET /platform/analytics` (`AnalyticsQuerySchema`), `GET /platform/audit` (`AuditQuerySchema`). Lenient by design — every field optional, numerics coerced, unknown keys stripped, filter strings left unrestricted — so **no previously-working request is newly rejected**. The win is that a malformed numeric (`limit=abc`, `page=-5`) becomes a clean 400 instead of a potential 500, and the query contract is documented in a schema.
  - The per-param `@Query('x')` list endpoints (recovery, tenant-management, plan-requests, workspaces, audit, sync/jobs) were reviewed and **left as-is**: each service already clamps `limit`/`offset`/`pageSize` defensively (audit 5–100, recovery/tenant-mgmt 1–200, page ≥ 1), so there is no unbounded-pagination gap and converting them would be churn without a safety benefit.

**Verified:** API **325/325 tests** + lint + typecheck green after both changes.

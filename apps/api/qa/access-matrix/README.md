# Access matrix: live tenant-isolation and plan checks

Runs about 200 HTTP checks against the **real API** (guards, services, SQL) to
prove two things for every page's routes:

1. **Tenant isolation.** No workspace can read, change or delete another
   workspace's data, whether by ID, by list filters, by `organizationId` or
   `tenantId` in a request body, or by a workspace header.
2. **Plan and billing rules.** Plan features, device and user limits, and
   expiry are enforced. Reads stay open, renewal is allowed, and super-admin
   overrides are audited.

```bash
pnpm db:test:setup                               # once: creates attendance_test
pnpm --filter @attendance/api qa:access-matrix   # exit code 1 if any check fails
```

## What it does

1. **Refuses to run** unless the database name ends in `_test` and is not the
   app database (`TEST_DB_DATABASE`, default `attendance_test`). It also
   refuses if `QA_PORT` (default `4100`) is already in use, so the checks can
   only ever hit the throwaway API.
2. **Prepares the test database.** It applies migrations and the RBAC seed,
   deletes rows from the previous run (QA tenants only), and seeds:

   | Tenant       | Plan                      | Purpose                                                          |
   | ------------ | ------------------------- | ---------------------------------------------------------------- |
   | QA-ALPHA (A) | Enterprise                | owner of the records under attack; attacker on plan-gated routes |
   | QA-BETA (B)  | Free, at its 2-device cap | cross-tenant attacker; plan features and limits                  |
   | QA-GAMMA (C) | PRO, expired              | expiry rules                                                     |

   Each tenant gets an admin and a viewer, plus a `qa-super@qa.test` super
   admin. The password is random per run and never printed.

3. **Starts a throwaway API** on `QA_PORT` against the test database, runs
   [`matrix.mjs`](matrix.mjs), and stops the API again, even on failure.

## Sections

| #     | Checks                                                                                                         |
| ----- | -------------------------------------------------------------------------------------------------------------- |
| setup | A and B create devices, mappings, receivers, roles, users, punches, plan requests and payments through the API |
| 1     | no token → 401                                                                                                 |
| 2     | B opening, editing or deleting A's records by ID → 404 (and A reaching B on plan-gated routes)                 |
| 3     | 26 lists and filters never show another tenant (with positive controls)                                        |
| 4     | another tenant's `organizationId`/`tenantId` in request bodies, a foreign role, a foreign workspace header     |
| 5     | platform-only routes → 403 for tenant admins                                                                   |
| 6     | viewers cannot write                                                                                           |
| 7     | Free plan: missing features → `FEATURE_NOT_IN_PLAN`; device and user limits                                    |
| 8     | expired plan: writes → `SUBSCRIPTION_EXPIRED`; reads, deactivation, renewal and payment allowed                |
| 9     | super admin: platform pages, override audited, impersonation read-only                                         |
| 10    | expired plan renewed by a simulated payment → active again, writes work, re-renewal refused                    |

Add a check whenever a page gains a route. Each check is one line:
`check(name, token, method, path, body, expectedStatus | predicate)`.

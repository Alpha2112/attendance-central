# Public website, sign-in and registration: screenshot evidence

Captured 2026-12-17 (homepage shots 01–05 and 17 re-captured after the immersive redesign) from the local dev stack (`next dev` on `lvh.me:3001` / `localhost:3001`,
API on :4000) in Chrome. Mobile (390 px) and tablet (820 px) views were rendered in same-origin
iframes because the browser window could not be resized below desktop width.

**Data shown:** product previews on the homepage use labelled *sample data*, not real
attendance records. The registration run used a fictional demo organization
("Demo Attendance Co", administrator "Dana Demo"). No passwords, tokens, secrets or real
employee records appear. `11-…` shows the existing workspace address `techive` being reported
as taken (an organization slug, not personal data).

| # | File | What it shows |
|---|------|---------------|
| 01 | `01-home-desktop-hero.jpg` | Homepage hero: serif headline, CSS 3D scene (terminal → live punches → delivery receipt) |
| 02 | `02-home-product-tour.jpg` | Product tour: vertical tabs, tilting window mirroring the Live screen |
| 03 | `03-home-hero-mobile-tablet.jpg` | 3D hero at 390 px and 820 px (no horizontal overflow) |
| 04 | `04-home-dark-hero.jpg` | Hero in dark mode |
| 05 | `05-home-dark-journey-signed.jpg` | Sticky "journey of a punch", step 4 (signed delivery), dark mode |
| 06 | `06-login-desktop-dark.jpg` | Redesigned sign-in, split layout, dark mode |
| 07 | `07-mobile-home-login-register.jpg` | Homepage, sign-in, register at 390 px |
| 08 | `08-register-org-validation.jpg` | Step 1: required-field validation |
| 09 | `09-register-contact-invalid-email.jpg` | Step 2: invalid organization email |
| 10 | `10-register-workspace-available.jpg` | Step 3: live address check, available |
| 11 | `11-register-workspace-taken.jpg` | Step 3: address already taken (server check) |
| 12 | `12-register-admin-password-mismatch.jpg` | Step 4: confirmation mismatch + strength meter |
| 13 | `13-register-review.jpg` | Step 5: review with per-section Edit |
| 14 | `14-register-success.jpg` | Success screen after the server returned 200 (awaiting email verification) |
| 15 | `15-register-desktop-dark.jpg` | Registration wizard, dark mode |
| 16 | `16-admin-provision-drawer-shared-form.jpg` | Admin Provision Tenant drawer using the same shared fields |
| 17 | `17-home-mobile-journey-tablet-features.jpg` | Journey step inline at 390 px; Features bento at 820 px |

Automated evidence: `apps/api/src/__tests__/registration.spec.ts` (13 tests),
`apps/dashboard/src/__tests__/tenant-form.spec.ts` (5 tests), and access-matrix section 10
(`pnpm qa:access-matrix`, registration → verify → sign-in → isolation, 272/272 on `attendance_test`).

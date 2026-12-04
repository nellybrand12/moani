# SEC-01 — Admin registration lockdown

## Problem
`POST /auth/admin/register` was publicly reachable (OTP only proved phone
ownership) and accepted an arbitrary `permissionsLevel`, so anyone could
create an admin.

## Fix
| Area | Change |
|------|--------|
| Endpoint | `@UseGuards(JwtAuthGuard, AdminGuard)` on `POST /auth/admin/register` (`src/auth/auth.controller.ts`). |
| Service | `registerAdmin(dto, actorUserId)` creates the User, AdminProfile and AuditLog in one transaction. No OTP, no token issued for the new admin; phone stored unverified. |
| Privilege | `permissionsLevel` is optional, integer 1–10, and only reachable by an authenticated admin. |
| Audit | Every creation writes `AuditLog { actorUserId, action: 'ADMIN_CREATED', targetType: 'User', targetId, metadata.permissionsLevel }`. |
| Bootstrap | `scripts/seed-admin.ts` / `npm run seed:admin` creates the first admin. |

Responses: no token → 401; USER / MERCHANT → 403; ADMIN → 201.

> Breaking change: `otp` was removed from `AdminRegisterDto` and the response
> no longer contains `accessToken`.

## Seed script
Env vars (all required): `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PHONE`,
`SEED_ADMIN_PASSWORD` (≥ 8 chars), `SEED_ADMIN_FULL_NAME`, plus `DATABASE_URL`.

```bash
SEED_ADMIN_EMAIL=admin@example.com SEED_ADMIN_PHONE=+237670000001 \
SEED_ADMIN_PASSWORD='change-me-now' SEED_ADMIN_FULL_NAME='First Admin' \
npm run seed:admin
```

Idempotent: matches on phone or email. Existing admin → `exists` (password
untouched); admin missing a profile → profile added; existing non-admin →
error (never promoted). Seeded admin gets `permissionsLevel` 10 and an audit
entry with `source: 'seed'`.

## Running on Railway
1. In the service's **Variables**, set the four `SEED_ADMIN_*` vars (`DATABASE_URL` is already present).
2. Run against the production environment from your machine:
   ```bash
   railway link
   railway run npm run seed:admin
   ```
   (`railway run` uses the service's variables locally; if `DATABASE_URL` is the
   internal host, use the public/proxy URL instead, or use `railway ssh` and run
   the command in the container — note dev dependencies such as `ts-node` must
   be available there.)
3. Expect `seed:admin → created (…)`. Re-running prints `exists`.
4. **Remove `SEED_ADMIN_PASSWORD`** from Railway variables afterwards and
   change the password.

## Tests
- `test/admin-register.e2e-spec.ts` — 401 / 403 (USER, MERCHANT) / 201 (ADMIN), audit written.
- `test/seed-admin.e2e-spec.ts` — seed run twice creates one admin.
- `src/auth/auth.service.spec.ts` — unit tests.

Run: `npm test` and `npm run test:e2e`.


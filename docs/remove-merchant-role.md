# Removal of `MERCHANT` Role

> Date: 2026-12-04
> Scope: `prisma/schema.prisma`, `prisma/migrations/`, `src/auth/`, `src/common/guards/`, `src/lib/audit-log/`, `test/`

## Overview

Following the decoupling of KYC (`KycProfile`) and business ownership (`Business`) from `Role.MERCHANT` (see [kyc-business-decoupling.md](./kyc-business-decoupling.md)), the `MERCHANT` role is no longer needed and has been removed from the system. The `Role` enum now contains only `USER` and `ADMIN`.

---

## 1. Removed Auth Endpoint & Guard

- **Endpoint removed:** `POST /auth/merchant/register` in `src/auth/auth.controller.ts`
- **DTO removed:** `src/auth/dto/merchant-register.dto.ts` (`MerchantRegisterDto`)
- **Service method removed:** `AuthService.registerMerchant()` in `src/auth/auth.service.ts`
- **Guard removed:** `src/common/guards/merchant.guard.ts` (`MerchantGuard`) and its unit test `src/common/guards/merchant.guard.spec.ts`

All non-admin accounts register through `POST /auth/register` (assigned `Role.USER`) and gain access to KYC verification (`/kyc/profile`) and business creation (`/businesses`) regardless of role.

---

## 2. Database Migration & Enum Narrowing

- **Schema:** `enum Role` in `prisma/schema.prisma` now defines only `USER` and `ADMIN`.
- **Migration:** `prisma/migrations/20261204010500_remove_merchant_role/migration.sql` executes in order:
  1. `UPDATE "users" SET "role" = 'USER' WHERE "role" = 'MERCHANT';` — migrates every existing `MERCHANT` account to `USER`.
  2. `ALTER TYPE "Role" RENAME TO "Role_old";`
  3. `CREATE TYPE "Role" AS ENUM ('USER', 'ADMIN');`
  4. `ALTER TABLE "users" ALTER COLUMN "role" DROP DEFAULT;`
  5. `ALTER TABLE "users" ALTER COLUMN "role" TYPE "Role" USING ("role"::text::"Role");`
  6. `ALTER TABLE "users" ALTER COLUMN "role" SET DEFAULT 'USER';`
  7. `DROP TYPE "Role_old";`

Verified against PostgreSQL with existing `MERCHANT`, `USER`, and `ADMIN` rows: `MERCHANT` rows converted cleanly to `USER`, the default `'USER'::"Role"` remained intact, `pg_enum` contains only `USER` and `ADMIN`, and `prisma migrate diff` reported zero schema drift.

---

## 3. JWT Backward Compatibility (`JwtStrategy`)

Existing JWTs issued prior to the migration may carry `{ sub, role: 'MERCHANT' }` in their signed payload. Because `JwtStrategy.validate()` (`src/auth/strategies/jwt.strategy.ts`) ignores the token's `role` claim and re-reads `{ id, role }` from PostgreSQL `users` on every request, those tokens continue to validate and authenticate as `Role.USER` immediately once the migration runs.

Covered by:
- Unit test: `src/auth/strategies/jwt.strategy.spec.ts`
- E2E test: `test/auth.e2e-spec.ts` (`GET /auth/me` with a signed JWT carrying `role: 'MERCHANT'`)

---

## 4. Codebase & Test Cleanup

- Removed all remaining `MERCHANT` references across `src/common/guards/` (`admin.guard.ts`, `admin.guard.spec.ts`, `user-access.guard.ts`, `user-access.guard.spec.ts`, `kyc-verified.guard.spec.ts`), `src/lib/audit-log/` (`audit-log.service.ts`, `audit-log.service.spec.ts`), `src/auth/` (`auth.service.spec.ts`, `throttle.spec.ts`), and `test/` (`admin-register.e2e-spec.ts`, `business-kyc.e2e-spec.ts`).
- `test/admin-register.e2e-spec.ts` now tests `403 Forbidden` for `USER` only.
- `test/business-kyc.e2e-spec.ts` covers `USER` and `ADMIN` flows and verifies `404` for removed `/auth/merchant/register` and `/merchants/*` routes.

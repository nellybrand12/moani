# Email Normalization on Write Paths & Lowercase Backfill

> Date: 2026-12-04
> Scope: `src/common/utils/email.util.ts`, DTOs, `AuthService`, `UsersService`, `BusinessService`, `scripts/seed-admin.ts`, `scripts/backfill-email-lowercase.ts`

## Problem

`AuthService.login()` lowercases and trims email identifiers before looking up `users.email`, whereas `POST /auth/register`, `POST /auth/admin/register`, and `PATCH /users/:id` previously stored `email` verbatim as submitted. A user who registered or updated their email with uppercase letters could not log in using their email address.

---

## 1. Shared Normalization Utility & DTO Transform

- **`src/common/utils/email.util.ts`:**
  - `normalizeEmail(email)`: trims leading/trailing whitespace and lowercases strings (returning `null`/`undefined` unchanged).
  - `@NormalizeEmail()`: `class-transformer` `@Transform` decorator using `normalizeEmail()`, applied during NestJS `ValidationPipe` (`transform: true`) before `@IsEmail()` validation runs.
- **DTOs decorated with `@NormalizeEmail()`:**
  - `RegisterDto.email` (`src/auth/dto/register.dto.ts`)
  - `AdminRegisterDto.email` (`src/auth/dto/admin-register.dto.ts`)
  - `LoginDto.email` (`src/auth/dto/login.dto.ts`)
  - `UpdateUserDto.email` (`src/users/dto/update-user.dto.ts`)
  - `AddBusinessDto.businessEmail` (`src/module/business/dto/add-business.dto.ts`)
- **Service & script write paths (defense in depth for direct callers):**
  - `AuthService.register()` and `AuthService.registerAdmin()` (`src/auth/auth.service.ts`) normalize via `normalizeEmail()`.
  - `UsersService.update()` (`src/users/users.service.ts`) normalizes via `normalizeEmail()` before checking `emailChanging`, persisting, and sending the verification OTP (so casing-only updates matching the stored lowercase email do not reset `isEmailVerified`).
  - `BusinessService.addBusiness()` (`src/module/business/business.service.ts`) normalizes `businessEmail`.
  - `normalizeLoginIdentifier()` (`src/auth/otp-rate-limit.util.ts`) and `readSeedInput()` (`scripts/seed-admin.ts`) reuse `normalizeEmail()`.

---

## 2. Backfill Script (`scripts/backfill-email-lowercase.ts`)

Normalizes existing `users.email` rows safely:

```bash
npm run backfill:email-lowercase              # dry-run (default, no DB writes)
npm run backfill:email-lowercase -- --apply   # apply updates (or APPLY=true)
```

### Collision Handling
- Scans all users with `email IS NOT NULL` and groups them by `normalizeEmail(email)`.
- If two or more rows map to the same normalized email (differing only by case/whitespace), **neither row is modified** even under `--apply`.
- Collisions are recorded in `stats.collisions` and printed as `[COLLISION]` warnings with each colliding `user.id` and raw `email` for manual resolution.
- Non-colliding rows that differ from their normalized form are updated once; already-normalized rows are skipped (idempotent).

---

## 3. Tests

- `src/common/utils/email.util.spec.ts`: unit tests for `normalizeEmail()`, `@NormalizeEmail()` across DTOs, and `backfillEmailLowercase()` dry-run, apply, and case-collision preservation.
- `src/auth/auth.service.spec.ts`: verifies `register()` normalizes mixed-case/padded emails.
- `src/users/users.service.spec.ts`: verifies `update()` normalizes mixed-case emails and ignores casing-only changes matching the stored address.
- `test/auth.e2e-spec.ts`: end-to-end test registering with a mixed-case/padded email, logging in with lowercase/uppercase/mixed casing, and `PATCH /users/:id` with a mixed-case email.

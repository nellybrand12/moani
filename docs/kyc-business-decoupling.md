# KYC & Business Ownership Decoupling from `MERCHANT` Role

> Date: 2026-12-04
> Scope: `prisma/schema.prisma`, `src/module/business/`, `src/common/guards/`, `src/auth/`, `src/module/admin/`, `scripts/backfill-kyc-encryption.ts`

## Overview

Previously, KYC verification (`MerchantOwnerProfile`) and business ownership (`Business`) were coupled to `Role.MERCHANT`: only users registered via `POST /auth/merchant/register` received a `MerchantOwnerProfile` row, and all `/merchants/*` routes were gated behind `MerchantGuard` (`user.role === Role.MERCHANT`).

This change decouples KYC and business ownership from `Role.MERCHANT` so **any authenticated user** (`USER`, `MERCHANT`, or `ADMIN`) can hold a KYC profile, undergo KYC verification, and own businesses once verified. `Role.MERCHANT` and `POST /auth/merchant/register` are intentionally preserved in this task and are not removed yet.

---

## 1. Prisma Schema & Data-Preserving Migration

- **Model & table rename:** `MerchantOwnerProfile` (`merchant_owner_profiles`) is renamed to `KycProfile` (`kyc_profiles`), keeping the exact same columns (`id`, `userId`, `idDocumentType`, `idDocumentNumber`, `idDocumentUrl`, `kycStatus`, `kycSubmittedAt`, `kycVerifiedAt`, `verifiedByAdminId`) and 1:1 cascade relation with `User` (`User.kycProfile`).
- **Migration:** `prisma/migrations/20261204005200_rename_merchant_owner_profile_to_kyc_profile/migration.sql` runs `ALTER TABLE "merchant_owner_profiles" RENAME TO "kyc_profiles"` along with renaming the primary key constraint, unique `userId` index, and foreign key constraint. All existing rows are preserved in place without dropping or recreating the table.
- **Lazy `KycProfile` creation:** `AuthService.registerMerchant()` no longer creates a `KycProfile` row during registration (nor does `AuthService.register()`). Instead, `KycProfile` is created lazily on the user's first KYC action:
  - `BusinessService.findProfile(userId)` (`GET /kyc/profile`) uses `upsert` when no row exists yet, initializing `kycStatus = PENDING`.
  - `BusinessService.updateKycDocument(userId, input)` uses `upsert` so first-time document submission creates the `KycProfile` row on demand.

---

## 2. Module Rename, Routes & Authorization

- **Module rename:** `src/module/merchant/` (`MerchantModule`, `MerchantService`, `MerchantController`, `MerchantOwnerProfileEntity`) is renamed to `src/module/business/` (`BusinessModule`, `BusinessService`, `BusinessController`, `KycController`, `KycProfileEntity`). `AppModule` now imports `BusinessModule`.
- **Route changes:**

  | Previous Route | New Route | Auth & Gate |
  |---|---|---|
  | `POST /merchants/businesses` | `POST /businesses` | `JwtAuthGuard` + `KycVerifiedGuard` (`kycStatus === VERIFIED`, else `403`) |
  | `GET /merchants/businesses` | `GET /businesses` | `JwtAuthGuard` (any authenticated user gets own businesses) |
  | `GET /merchants/profile` | `GET /kyc/profile` | `JwtAuthGuard` (any authenticated user gets/initializes own KYC profile) |

- **Guard replacement:** `MerchantGuard` is removed from all business and KYC routes.
  - Any authenticated user (`USER`, `MERCHANT`, `ADMIN`) can call `GET /businesses` and `GET /kyc/profile` for their own account.
  - `POST /businesses` uses `KycVerifiedGuard` (and a defense-in-depth check in `BusinessService.addBusiness()`) to return `403 Forbidden` unless the caller has a `KycProfile` with `kycStatus === VERIFIED` (returning `403` when no profile exists yet or when status is `PENDING` / `REJECTED`).
  - `src/common/guards/merchant.guard.ts` and `Role.MERCHANT` remain in the codebase for now until the `MERCHANT` role is retired.

---

## 3. Encryption & Response Serialization (SEC-04)

- `KycProfile.idDocumentNumber` and `Business.taxId` continue to be encrypted at rest with AES-256-GCM (`v1:<iv>:<tag>:<data>`) via `EncryptionService`.
- `KycProfileEntity` (`@Exclude() idDocumentNumber`) and `BusinessEntity` (`@Exclude() taxId`) prevent either sensitive identifier from appearing in user-facing API responses enforced by the global `ClassSerializerInterceptor`.
- `scripts/backfill-kyc-encryption.ts` is updated to query and update `prisma.kycProfile` instead of `prisma.merchantOwnerProfile`.

---

## 4. `AdminService` & Test Coverage

- `AdminService.getMerchantProfileForKycReview()` is renamed to `AdminService.getKycProfileForReview()` and queries `prisma.db.kycProfile`, decrypting `idDocumentNumber` on demand.
- Added/updated test suites:
  - `src/module/business/business.service.spec.ts`
  - `src/common/guards/kyc-verified.guard.spec.ts`
  - `src/module/admin/admin.service.spec.ts`
  - `src/lib/crypto/encryption.service.spec.ts`
  - `src/auth/auth.service.spec.ts`
  - `test/business-kyc.e2e-spec.ts`

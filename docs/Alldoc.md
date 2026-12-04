# Moani Backend — Complete Project Documentation

> Last updated: 2026-12-04
> Stack: NestJS 11 (Express) · Prisma 7 · PostgreSQL (Supabase) · Redis (Upstash) · Railway

This document describes the whole backend as it exists in the repository today: what it can do, how it is structured, the database schema, every HTTP endpoint, the security controls, configuration, scripts, tests, and what is not built yet. Topic-specific deep dives live in the other files under `docs/` (linked at the end).

---

## 1. Overview

Moani is the backend for a Cameroon-focused fintech app. Today it provides:

- **Identity & onboarding** for two roles: `USER`, `ADMIN`.
- **Phone OTP verification** (SMS or WhatsApp via Africa's Talking) before any account is created.
- **JWT authentication** with Redis-backed logout and token revocation.
- **Email verification** by 6-digit email OTP (via Resend).
- **Multi-step forgot-password flow** by SMS OTP or email link, resistant to account enumeration.
- **User profile management** (view, update, delete, change transaction PIN).
- **KYC profiles and businesses**: any authenticated user can hold a KYC profile (`KycProfile`, created lazily on first KYC action) and own businesses once KYC-verified (`kycStatus = VERIFIED`).
- **Admin bootstrap and admin creation**, with an audit log entry for every admin created.
- **Security hardening**: Helmet + HSTS, HTTPS redirect, CORS allowlist, layered rate limiting, login lockout, AES-256-GCM encryption of KYC identifiers, log redaction.

Payments, wallets, and transactions are **not** implemented yet (see §13).

---

## 2. Technology Stack

| Concern | Choice |
|---|---|
| Framework | NestJS 11, Express adapter |
| Language | TypeScript 5 (CommonJS) |
| ORM | Prisma 7 (`prisma-client` generator → `generated/prisma`, `@prisma/adapter-pg`) |
| Database | PostgreSQL (Supabase) |
| Cache / counters | Redis via `ioredis` (Upstash, TLS) |
| Auth | `@nestjs/jwt`, `passport-jwt`, `bcrypt` (10 rounds) |
| Validation | `class-validator`, `class-transformer`, `libphonenumber-js` (`@IsPhoneNumber('CM')`) |
| Rate limiting | `@nestjs/throttler` (per IP) + custom Redis counters |
| Security headers | `helmet` |
| SMS / WhatsApp | `africastalking` |
| Email | `resend` |
| Tests | Jest 30, `ts-jest`, `supertest` |
| Hosting | Railway (Nixpacks), health check on `/health` |

---

## 3. Repository Layout

```
MOANI/
├── prisma/
│   ├── schema.prisma              # Data model
│   └── migrations/                # 10 SQL migrations (see §5.4)
├── prisma.config.ts               # Prisma v7 CLI config (uses MIGRATE_URL)
├── generated/prisma/              # Generated Prisma client (do not edit)
├── scripts/
│   ├── seed-admin.ts              # npm run seed:admin
│   └── backfill-kyc-encryption.ts # npm run backfill:kyc-encryption
├── src/
│   ├── main.ts                    # Bootstrap + configureSecurity()
│   ├── app.module.ts              # Root module, global ThrottlerGuard
│   ├── app.controller.ts          # GET /, GET /health
│   ├── auth/                      # Registration, login, OTP, email OTP, password reset
│   ├── users/                     # /users CRUD
│   ├── module/
│   │   ├── business/              # /businesses, /kyc/profile (KYC + business ownership)
│   │   └── admin/                 # AdminService (no controller yet)
│   ├── notifications/             # SmsService, WhatsappService (global)
│   ├── redis/                     # REDIS_CLIENT provider (global)
│   ├── lib/
│   │   ├── database/prisma/       # PrismaService (global)
│   │   ├── mail/                  # MailService (global)
│   │   ├── audit-log/             # AuditLogService (global)
│   │   ├── token-blacklist/       # TokenBlacklistService (global, Redis)
│   │   └── crypto/                # EncryptionService (global, AES-256-GCM)
│   └── common/
│       ├── guards/                # JwtAuthGuard, AdminGuard, KycVerifiedGuard, UserAccessGuard
│       ├── decorators/            # @CurrentUser()
│       ├── filters/               # ThrottlerExceptionFilter (429 + Retry-After)
│       ├── validators/            # @MinimumAge(n)
│       └── logging/               # delivery-fallback.util (OTP log redaction)
├── test/                          # e2e suites (jest-e2e.json)
├── docs/                          # This file + topic docs + specs
└── railway.json
```

### 3.1 Module Graph

```mermaid
flowchart TD
    App[AppModule]
    App --> Config[ConfigModule global]
    App --> Throttler[ThrottlerModule 100/min]
    App --> Redis[RedisModule global]
    App --> Prisma[PrismaModule global]
    App --> Blacklist[TokenBlacklistModule global]
    App --> Audit[AuditLogModule global]
    App --> Crypto[CryptoModule global]
    App --> Mail[MailModule global]
    App --> Notif[NotificationsModule global]
    App --> Users[UsersModule]
    App --> Auth[AuthModule]
    App --> Admin[AdminModule]
    App --> Business[BusinessModule]
    Auth --> Users
    Auth --> JWT[JwtModule]
    Auth --> Passport[PassportModule]
```

Infrastructure modules are `@Global()` and imported once in `AppModule`, per the project rule in `AGENTS.md`.

---

## 4. Request Pipeline

Configured in `src/main.ts` (`configureSecurity()` + `bootstrap()`), in this order:

1. `trust proxy = 1`: `req.ip` / `req.protocol` reflect the client behind Railway's proxy.
2. **Helmet** with HSTS `max-age=31536000; includeSubDomains` (no preload).
3. **HTTPS redirect** (production only): any non-HTTPS request gets a `308` to `PUBLIC_BASE_URL + originalUrl`. `GET /health` is exempt. The Host header is never used.
4. **CORS** only when `CORS_ORIGINS` is set: exact-match allowlist, `credentials: true`, and startup fails if `*` is present.
5. Global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`).
6. Global `ClassSerializerInterceptor`, so `@Exclude()` fields are stripped from responses.
7. Global `ThrottlerExceptionFilter`: every 429 gets `Retry-After` and `{ statusCode, message, retryAfter }`. Other `HttpException`s pass through unchanged.
8. Global `ThrottlerGuard` (`APP_GUARD`): 100 requests / 60 s per IP unless overridden.

---

## 5. Database Schema

Source of truth: `prisma/schema.prisma`. All tables use UUID primary keys.

### 5.1 Entity-Relationship Diagram

```mermaid
erDiagram
    User ||--o{ PasswordResetSession : "has"
    User ||--o| AdminProfile : "has (ADMIN)"
    User ||--o| KycProfile : "has (lazy)"
    User ||--o{ Business : "owns"

    User {
        uuid id PK
        string phone UK
        boolean isPhoneVerified
        boolean isEmailVerified
        string email UK "nullable"
        string firstName
        string lastName
        string profilePicture "nullable, default placeholder"
        string passwordHash
        datetime dateOfBirth "nullable"
        string transactionPinHash "nullable"
        Role role "USER | ADMIN"
        datetime createdAt
        datetime updatedAt
    }
    PasswordResetSession {
        uuid id PK
        uuid userId FK
        ResetMethod method "nullable, OTP | EMAIL_LINK"
        string otpHash "nullable, bcrypt"
        string emailTokenHash "nullable, bcrypt"
        datetime expiresAt
        datetime usedAt "nullable"
        int attempts
        datetime createdAt
    }
    AdminProfile {
        uuid id PK
        uuid userId FK,UK
        string department "nullable"
        int permissionsLevel "default 1"
        datetime createdAt
    }
    KycProfile {
        uuid id PK
        uuid userId FK,UK
        IdDocumentType idDocumentType "nullable"
        string idDocumentNumber "nullable, AES-256-GCM v1:"
        string idDocumentUrl "nullable, private object path"
        KycStatus kycStatus "default PENDING"
        datetime kycSubmittedAt "nullable"
        datetime kycVerifiedAt "nullable"
        string verifiedByAdminId "nullable"
    }
    Business {
        uuid id PK
        uuid ownerId FK
        string businessName
        BusinessType businessType
        string businessEmail "nullable"
        string businessPhone "nullable"
        string address
        string city
        BusinessTier tier "default TIER_1"
        string registrationNumber "nullable"
        string registrationDocumentUrl "nullable, private object path"
        string taxId "nullable, AES-256-GCM v1:"
        VerificationStatus verificationStatus "default PENDING"
        OperationalStatus operationalStatus "default ACTIVE"
        datetime verifiedAt "nullable"
        string verifiedByAdminId "nullable"
        datetime createdAt
    }
    AuditLog {
        uuid id PK
        string actorUserId "indexed"
        string action
        string targetType
        string targetId "indexed"
        json metadata "nullable"
        datetime createdAt
    }
```

`AuditLog` has no foreign keys on purpose. It keeps records even if the actor or target is deleted, and it can store `anonymous` actors.

### 5.2 Tables

| Model | Table | Purpose | Cascade |
|---|---|---|---|
| `User` | `users` | Every account, regardless of role | n/a |
| `PasswordResetSession` | `password_reset_sessions` | One row per forgot-password attempt | Deleted with user |
| `AdminProfile` | `admin_profiles` | 1:1 extension for `ADMIN` users | Deleted with user |
| `KycProfile` | `kyc_profiles` | 1:1 KYC record for any `User` (created lazily) | Deleted with user |
| `Business` | `businesses` | Businesses owned by any `User` (1:N) | Deleted with owner |
| `AuditLog` | `audit_logs` | Append-only audit trail | None |

**Indexes:** `users.phone` (unique), `users.email` (unique), `admin_profiles.userId` (unique), `kyc_profiles.userId` (unique), `businesses(ownerId)`, `businesses(verificationStatus)`, `businesses(tier)`, `audit_logs(actorUserId)`, `audit_logs(targetId)`.

### 5.3 Enums

| Enum | Values |
|---|---|
| `Role` | `USER`, `ADMIN` |
| `ResetMethod` | `OTP`, `EMAIL_LINK` |
| `IdDocumentType` | `NATIONAL_ID`, `PASSPORT`, `DRIVERS_LICENSE` |
| `KycStatus` | `PENDING`, `VERIFIED`, `REJECTED` |
| `BusinessType` | `RETAIL`, `SALON_BARBERSHOP`, `RESTAURANT_FOOD`, `SERVICES`, `TRANSPORT`, `WHOLESALE`, `OTHER` |
| `BusinessTier` | `TIER_1` (informal, owner KYC only), `TIER_2` (formally registered, KYB) |
| `VerificationStatus` | `PENDING`, `VERIFIED`, `REJECTED` |
| `OperationalStatus` | `ACTIVE`, `SUSPENDED` |

### 5.4 Migration History

| Migration | Change |
|---|---|
| `20260813161109_init_users` | Initial users table |
| `20260815012548_add_users_and_otp` | User fields + OTP support |
| `20260815210000_add_is_email_verified` | `isEmailVerified` |
| `20260819000000_add_profile_picture` | `profilePicture` |
| `20260827000000_add_password_reset_session` | `password_reset_sessions` |
| `20260903024031_add_reset_method_enum` | `ResetMethod` enum |
| `20260903041118_add_merchant_role_and_audit_log` | `MERCHANT` role, `audit_logs` |
| `20260903183517_add_admin_and_merchant_owner_business_schema` | Admin/merchant profiles, businesses, KYC enums |
| `20261204005200_rename_merchant_owner_profile_to_kyc_profile` | Rename `merchant_owner_profiles` to `kyc_profiles` (preserves rows) |
| `20261204010500_remove_merchant_role` | Migrate `MERCHANT` users to `USER`, recreate `Role` enum (`USER`, `ADMIN`) |

Migrations run automatically on deploy (`npx prisma migrate deploy` in `start:prod` / `railway.json`). The CLI uses `MIGRATE_URL`; the runtime client uses `DATABASE_URL` through a `pg` pool (max 5 connections).

### 5.5 Sensitive Data at Rest

| Field | Protection |
|---|---|
| `users.passwordHash`, `users.transactionPinHash` | bcrypt (10 rounds), `@Exclude()` from responses |
| `password_reset_sessions.otpHash`, `emailTokenHash` | bcrypt |
| `kyc_profiles.idDocumentNumber` | AES-256-GCM `v1:<iv>:<tag>:<data>`, `@Exclude()` from user-facing responses |
| `businesses.taxId` | AES-256-GCM `v1:<iv>:<tag>:<data>`, `@Exclude()` from user-facing responses |
| `idDocumentUrl`, `registrationDocumentUrl` | Must hold a **private-bucket object path**. Signed URLs are generated on demand (upload not built yet) |

### 5.6 Redis Keys

| Key | Value | TTL | Owner |
|---|---|---|---|
| `otp:<phone>` | `{ codeHash, attempts }` | `OTP_TTL_MINUTES` (10 min) | `OtpService` |
| `otp-cooldown:<phone>` | `1` | 90 s (`SET NX`) | `OtpService` |
| `otp-hourly:<phone or email>` | counter | 3600 s | `OtpService`, `PasswordResetService` |
| `email-otp:<userId>` | `{ codeHash, attempts }` | `OTP_TTL_MINUTES` | `EmailOtpService` |
| `email-otp-cooldown:<userId>` | `1` | 90 s (`SET NX`) | `EmailOtpService` |
| `email-otp-hourly:<userId>` | counter | 3600 s | `EmailOtpService` |
| `pwd-reset-cooldown:<sessionId>` | `1` | 90 s (`SET NX`) | `PasswordResetService` |
| `login-fail:<normalized phone or email>` | counter | 900 s | `AuthService` |
| `bl:<sha256(jwt)>` | `1` | Remaining JWT lifetime | `TokenBlacklistService` |

---

## 6. Roles and Authorization

| Role | Created by | Profile | Can do |
|---|---|---|---|
| `USER` | `POST /auth/register` (OTP) | none (`KycProfile` created lazily) | Manage own `/users/:id`, auth flows, `/kyc/profile`, `/businesses` (create requires `kycStatus=VERIFIED`) |
| `ADMIN` | `npm run seed:admin` (first) or `POST /auth/admin/register` by an existing admin | `AdminProfile` | Everything a user can do, plus `GET /users`, any `/users/:id`, create admins |

**Guards** (`src/common/guards/`):

| Guard | Rule |
|---|---|
| `JwtAuthGuard` | Checks the Redis blacklist first (fails closed with 401 if Redis errors), then validates the Bearer JWT. `JwtStrategy.validate` re-reads the user from the DB on every request, so deleted users get 401 and role changes take effect immediately (including pre-migration tokens carrying `role: MERCHANT`, which authenticate as `USER`). |
| `AdminGuard` | `user.role === ADMIN`, else 403 |
| `KycVerifiedGuard` | `KycProfile.kycStatus === VERIFIED`, else 403 |
| `UserAccessGuard` | Allows `ADMIN`, or the owner when `user.id` and `params.id` are both defined and equal. Otherwise 403. |

JWT payload: `{ sub: userId, role }`, signed with `JWT_SECRET`, expiring after `JWT_EXPIRES_IN` (default `7d`).

---

## 7. HTTP API Reference

Unless stated otherwise, every route inherits the global limit of 100 req/min per IP. Phone numbers must be valid Cameroon numbers (`@IsPhoneNumber('CM')`). Passwords need at least 8 characters with a lowercase letter, an uppercase letter, and a digit.

### 7.1 App

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/` | none | Returns `Hello World!` |
| GET | `/health` | none | `{ status: 'ok', timestamp }`. Never throttled, never HTTPS-redirected. |

### 7.2 Auth (`/auth`)

| Method | Path | Auth | IP limit | Body / Query | Result |
|---|---|---|---|---|---|
| POST | `/otp/send` | none | 3 / 15 min | `{ phone, channel?: 'sms'\|'whatsapp' }` | 200 `{ message }`. 409 if the phone is already registered or the 90 s cooldown is active (`retryAfterSeconds`). 429 after 5 sends/hour per phone. |
| POST | `/register` | none | global | `{ phone, otp, firstName, lastName, email?, password, dateOfBirth (≥18), transactionPin (4-6 digits) }` | 201 `{ accessToken, user }` (role `USER`) |
| POST | `/admin/register` | JWT + Admin | global | `{ phone, email, password, firstName, lastName, department?, permissionsLevel? (1-10) }` | 201 `{ user }` (no token). Writes `ADMIN_CREATED` audit log. 401 / 403 otherwise. |
| POST | `/login` | none | 20 / 15 min | `{ phone \| email, password }` (exactly one) | 200 `{ accessToken, user }`. 401 `Invalid credentials`. 429 after 5 failures per identifier in 15 min. |
| GET | `/me` | JWT | global | n/a | Current user |
| POST | `/logout` | JWT | global | Bearer header | Blacklists the token in Redis for its remaining lifetime |
| POST | `/email/verify` | JWT | global | `{ otp }` | Sets `isEmailVerified=true` |
| POST | `/password-reset/initiate` | none | 3 / 15 min | `{ phoneNumber }` | Always 200 `{ resetSessionId }` (JWT). Unknown phones get a "ghost" session. 429 after 5/hour per phone. |
| POST | `/password-reset/method` | none | 3 / 15 min | `{ resetSessionId, method: 'OTP'\|'EMAIL_LINK' }` | Always 200 generic message. `OTP` sends an SMS code; `EMAIL_LINK` sends a link only if the email is verified. 409 cooldown, 429 hourly cap. |
| POST | `/password-reset/verify-otp` | none | 5 / 15 min | `{ resetSessionId, otp }` | 200 `{ resetToken }`. Session locks after 5 wrong attempts. |
| GET | `/password-reset/email/verify` | none | global | `?sessionId&token` | 200 `{ resetToken }` |
| POST | `/password-reset/complete` | none | 3 / 15 min | `{ resetToken, newPassword, confirmPassword }` | Updates the password, blacklists the reset token, sends "password changed" SMS (and email if verified) |

### 7.3 Users (`/users`), all require JWT

| Method | Path | Extra guard | Notes |
|---|---|---|---|
| GET | `/users` | `AdminGuard` | List all users |
| GET | `/users/:id` | `UserAccessGuard` | UUID validated |
| PATCH | `/users/:id` | `UserAccessGuard` | `{ firstName?, lastName?, email?, profilePicture?, transactionPin?, password? }`. Changing the email resets `isEmailVerified` and sends an email OTP. Changing the PIN requires the current `password`. |
| DELETE | `/users/:id` | `UserAccessGuard` | Hard delete; profiles, sessions and businesses cascade |

### 7.4 Businesses & KYC (`/businesses`, `/kyc`), all require JWT (any role)

| Method | Path | Extra guard | Notes |
|---|---|---|---|
| POST | `/businesses` | `KycVerifiedGuard` | `{ businessName, businessType, address, city, businessEmail?, businessPhone? }`. 403 unless `kycStatus=VERIFIED`. Creates a `TIER_1` business (`taxId` excluded). |
| GET | `/businesses` | none | Own businesses, newest first (`taxId` excluded) |
| GET | `/kyc/profile` | none | Own KYC profile (`idDocumentNumber` excluded); lazily creates a `PENDING` `KycProfile` on first access |

### 7.5 Error Shapes

| Status | Body |
|---|---|
| 400 | Nest validation error (`message: string[]`) |
| 401 | `{ statusCode, message }` |
| 409 (cooldown) | `{ statusCode: 409, message, retryAfterSeconds }` |
| 429 | `{ statusCode: 429, message, retryAfter }` + `Retry-After` header |
| 503 | Production with no SMS/mail provider and `OTP_CONSOLE_FALLBACK=false` |

---

## 8. Key Flows

### 8.1 Registration (`POST /auth/register`)

```mermaid
sequenceDiagram
    participant C as Client
    participant A as API
    participant R as Redis
    participant S as Africa's Talking
    C->>A: POST /auth/otp/send {phone}
    A->>R: SET otp-cooldown NX EX 90
    A->>R: INCR otp-hourly (max 5/h)
    A->>R: SET otp:phone {bcrypt hash} EX 600
    A->>S: send SMS / WhatsApp
    C->>A: POST /auth/register {phone, otp, ...}
    A->>R: GET otp:phone, bcrypt compare, DEL
    A->>A: create User (isPhoneVerified=true)
    A-->>C: 201 {accessToken, user}
```

If the SMS send fails, the cooldown key is deleted so the user can retry immediately.

### 8.2 Login with Lockout

1. Normalize the identifier (phone without spaces, email lowercased).
2. If `login-fail:<id>` ≥ 5, return 429 with the remaining TTL.
3. Look up the user and bcrypt-compare. Unknown identifiers are counted exactly like known ones, so responses are identical.
4. On failure, `INCR` the counter (`EXPIRE 900` on the first). The 5th failure writes a `LOGIN_IDENTIFIER_LOCKED` audit entry and returns 429.
5. On success, `DEL` the counter and issue a JWT.

### 8.3 Forgot Password

```mermaid
flowchart LR
    I["initiate(phone)"] --> S["resetSessionId JWT, 10 min"]
    S --> M{"method"}
    M -->|OTP| O["SMS code, bcrypt in session row"]
    M -->|EMAIL_LINK| E["email link, verified email only"]
    O --> V1["verify-otp, max 5 attempts"]
    E --> V2["email/verify"]
    V1 --> T["resetToken JWT, 5 min, single use"]
    V2 --> T
    T --> X["complete: new hash, blacklist token, notify"]
```

Unknown phones get a session JWT with `sub: null`, and every later step silently does nothing, so the flow cannot be used to enumerate accounts.

### 8.4 Admin Bootstrap

1. Set `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PHONE`, `SEED_ADMIN_PASSWORD`, `SEED_ADMIN_FULL_NAME`.
2. Run `npm run seed:admin` (idempotent; refuses to promote an existing non-admin).
3. That admin can then create others through `POST /auth/admin/register`. Each creation is audited in the same transaction.

---

## 9. Infrastructure Services

| Service | Location | Responsibility |
|---|---|---|
| `PrismaService` | `src/lib/database/prisma` | Prisma v7 client exposed as `.db`, connect/disconnect lifecycle |
| `REDIS_CLIENT` | `src/redis` | `ioredis` instance from `REDIS_URL` |
| `MailService` | `src/lib/mail` | Resend email. Stub mode when the key is missing or `dev`. |
| `SmsService` | `src/notifications` | Africa's Talking SMS + shared OTP dispatch. WhatsApp first if requested, SMS fallback. |
| `WhatsappService` | `src/notifications` | Africa's Talking WhatsApp (requires `AT_WHATSAPP_NUMBER`) |
| `TokenBlacklistService` | `src/lib/token-blacklist` | `revoke()` / `isRevoked()` on Redis, fails closed |
| `AuditLogService` | `src/lib/audit-log` | `log(actor, action, targetType, targetId, metadata?, tx?)` |
| `EncryptionService` | `src/lib/crypto` | AES-256-GCM `encrypt` / `decrypt` / `isEncrypted` |
| `delivery-fallback.util` | `src/common/logging` | Shared stub/fallback logging with recipient masking |

**Audit actions in use:** `ADMIN_CREATED` (API and seed), `LOGIN_IDENTIFIER_LOCKED`.

---

## 10. Security Controls Summary

| ID | Control | Doc |
|---|---|---|
| SEC-01 | Admin registration requires JWT + Admin. First admin comes from the seed script. Audited. | `security-sec-01-admin-registration.md` |
| SEC-02 | Helmet + HSTS, production 308 HTTPS redirect from `PUBLIC_BASE_URL` | `security-sec-02-helmet-https.md` |
| SEC-03 | OTPs, message bodies and reset links logged only when `OTP_CONSOLE_FALLBACK=true`; recipients masked; 503 in production if no provider | `security-sec-03-logging.md` |
| SEC-04 | AES-256-GCM for `idDocumentNumber` and `taxId`; excluded from user-facing responses; backfill script | `security-sec-04-kyc-encryption.md` |
| SEC-05 | Redis token blacklist (`bl:<sha256>`), fail-closed | `security-sec-05-token-blacklist.md` |
| SEC-06 | `UserAccessGuard` rejects the undefined-vs-undefined match | `security-sec-06-user-access-guard.md` |
| SEC-07 | CORS off by default; exact allowlist via `CORS_ORIGINS`; no wildcard | `security-sec-07-cors.md` |
| RL | Per-IP throttling, atomic OTP cooldown, 5/hour OTP cap, login lockout | `rate-limiting.md`, `rate-limit-otp-atomic-cooldown.md`, `rate-limit-login-lockout.md` |

Also in place: bcrypt for all secrets, OTP verify attempt caps (5), single-use reset tokens, anti-enumeration on login and password reset, a 503 instead of silently stubbing when a provider is missing in production, and audit entries.

---

## 11. Configuration (Environment Variables)

| Variable | Required | Used by | Notes |
|---|---|---|---|
| `DATABASE_URL` | yes | `PrismaService` | Runtime Postgres URL (direct or session mode) |
| `MIGRATE_URL` | yes (CLI) | `prisma.config.ts` | Migrations; never the transaction pooler |
| `REDIS_URL` | yes | `RedisModule` | `getOrThrow` |
| `JWT_SECRET` | yes | `AuthModule`, `JwtStrategy` | `getOrThrow` |
| `JWT_EXPIRES_IN` | no | `AuthModule` | Default `7d` |
| `ENCRYPTION_KEY` | yes | `EncryptionService` | Base64 32 bytes. Generate: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` |
| `NODE_ENV` | yes in prod | many | `production` enables the HTTPS redirect and the 503-on-missing-provider rule |
| `PUBLIC_BASE_URL` | yes in prod | `main.ts` | Must be `https://` |
| `CORS_ORIGINS` | no | `main.ts` | Comma-separated. Unset means CORS disabled. Add the admin dashboard origin here. |
| `PORT` | no | `main.ts` | Default 3000 |
| `OTP_TTL_MINUTES` | no | OTP services | Default 10 |
| `OTP_CONSOLE_FALLBACK` | no | delivery fallback | Default `false`. Keep `true` on Railway until Africa's Talking is live. |
| `PASSWORD_RESET_SESSION_TTL_MINUTES` | no | `PasswordResetService` | Default 10 |
| `PASSWORD_RESET_TOKEN_TTL_SECONDS` | no | `PasswordResetService` | Default 300 |
| `FRONTEND_URL` | no | `PasswordResetService` | Base of the email reset link. Default `http://localhost:3000` |
| `AT_API_KEY`, `AT_USERNAME` | for SMS | `SmsService` | Placeholder values are detected and treated as stub |
| `AT_SENDER_ID` | no | `SmsService` | SMS sender ID |
| `AT_WHATSAPP_NUMBER` | for WhatsApp | `WhatsappService` | |
| `RESEND_API_KEY` | for email | `MailService` | `dev` or empty means stub |
| `RESEND_FROM_EMAIL` | no | `MailService` | Default `noreply@moani.app` |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PHONE`, `SEED_ADMIN_PASSWORD`, `SEED_ADMIN_FULL_NAME` | seed only | `scripts/seed-admin.ts` | Remove the password from Railway after seeding |
| `APPLY` | backfill only | `scripts/backfill-kyc-encryption.ts` | `true` applies; default is a dry run |

`.env.example` also lists Firebase, Sentry, Campay and PawaPay variables. **No code reads them yet.**

---

## 12. Scripts, Build and Deploy

| Command | Purpose |
|---|---|
| `npm run start:dev` | Watch mode |
| `npm run build` | `prisma generate && nest build` |
| `npm run start:prod` | `prisma migrate deploy && node dist/src/main.js` |
| `npm test` | Unit tests (`src/**/*.spec.ts`) |
| `npm run test:e2e` | e2e tests (`test/*.e2e-spec.ts`) |
| `npm run test:cov` | Coverage |
| `npm run lint` / `format` | ESLint / Prettier |
| `npm run seed:admin` | Create the first ADMIN (idempotent) |
| `npm run backfill:kyc-encryption [-- --apply]` | Encrypt legacy plaintext KYC fields. Dry run by default, skips `v1:` values. |
| `npm run backfill:email-lowercase [-- --apply]` | Lowercase/trim legacy `users.email` rows. Dry run by default; detects and skips case collisions. |

**Railway:** Nixpacks build. The start command runs migrations and then the server. Health check is `/health` (100 s timeout). Restart on failure, up to 10 retries. To run a script against production: `railway run npm run seed:admin`.

---

## 13. Tests

| Suite | Covers |
|---|---|
| `src/auth/auth.service.spec.ts` | OTP send, register, admin register, login, lockout, reset on success, unknown-identifier parity |
| `src/auth/strategies/jwt.strategy.spec.ts` | DB role re-fetch (legacy `MERCHANT` token authenticates as `USER`), deleted user 401 |
| `src/auth/otp.service.spec.ts` | Hashed storage, atomic cooldown, concurrent sends (1 success + 1 409), rollback on failed send, 6th send returns 429 |
| `src/auth/email-otp.service.spec.ts` | Hashed email OTP storage, atomic cooldown, concurrent sends (1 success + 1 409), rollback on failed send, 6th send returns 429 |
| `src/auth/password-reset.service.spec.ts` | Full reset flow, ghost sessions, attempt lockout, concurrency, hourly cap |
| `src/auth/throttle.spec.ts` | Per-IP limits (OTP 3, login 20), health never throttled, 429 shape, dynamic `Retry-After` |
| `src/notifications/sms.service.spec.ts` | Every combination of `OTP_CONSOLE_FALLBACK` × environment × provider state for SMS, WhatsApp and Mail |
| `src/lib/token-blacklist/token-blacklist.service.spec.ts` | Key format, TTL, skips expired tokens, survives a new instance, fails closed |
| `src/lib/crypto/encryption.service.spec.ts` | Round trip, tamper detection, wrong key, `@Exclude`, backfill dry run and idempotency |
| `src/lib/audit-log/audit-log.service.spec.ts` | Audit writes |
| `src/users/users.service.spec.ts` | Users CRUD, PIN change, email change & normalization |
| `src/common/utils/email.util.spec.ts` | `normalizeEmail()`, `@NormalizeEmail()` DTO transforms, `backfill:email-lowercase` dry-run & collision safety |
| `src/module/business/business.service.spec.ts` | Lazy `KycProfile` creation, `idDocumentNumber`/`taxId` encryption, `kycStatus=VERIFIED` gate, response `@Exclude()` |
| `src/module/admin/admin.service.spec.ts` | `getKycProfileForReview()`, `getBusinessForKybReview()` decryption and 404s |
| `src/common/guards/*.spec.ts` | Admin, KycVerified and UserAccess guards (including undefined vs undefined) |
| `test/admin-register.e2e-spec.ts` | 401 / 403 (USER) / 201 (ADMIN) + audit |
| `test/business-kyc.e2e-spec.ts` | Role-independent `/kyc/profile` lazy creation, `/businesses` GET/POST (`403` unless `kycStatus=VERIFIED`), `@Exclude()`, removed `/auth/merchant/register` & `/merchants/*` 404 |
| `test/seed-admin.e2e-spec.ts` | Seed runs twice without duplicating; refuses to promote; env validation |
| `test/helmet-https.e2e-spec.ts` | HSTS/Helmet headers, 308 redirect, `/health` exemption, CORS allow/deny/wildcard |
| `test/auth.e2e-spec.ts` | Register (including mixed-case email → multi-case login + mixed-case `PATCH /users/:id`), self access 200, cross-user 403, legacy `MERCHANT` token re-read as `USER` on `/auth/me` |
| `test/app.e2e-spec.ts` | `/` and `/health` (boots the full `AppModule`, so it needs a real `REDIS_URL` and DB) |

---

## 14. Not Built Yet / Known Gaps

### Not built
- **Payments / wallet / transactions**: Campay and PawaPay variables exist only in `.env.example`.
- **Admin HTTP controller**: `AdminService.getKycProfileForReview()` and `getBusinessForKybReview()` exist but no routes expose them. There are also no KYC approve/reject endpoints.
- **KYC submission & KYB update endpoints**: `BusinessService.updateKycDocument()` and `updateBusinessTaxId()` exist but have no routes.
- **KYC/KYB document upload** and signed-URL generation (the design is documented in SEC-04).
- **Tier 2 business upgrade** flow.
- **Push notifications (Firebase)** and **Sentry**: not wired.
- **Redis storage for `@nestjs/throttler`**: per-IP counters are still in memory, so they are per instance only.

### Known issues to address
None currently tracked.

---

## 15. Related Documents

- `docs/email-normalization.md`: email normalization on all write paths and `backfill:email-lowercase`
- `docs/remove-merchant-role.md`: removal of `MERCHANT` role, `POST /auth/merchant/register`, and `MerchantGuard`
- `docs/kyc-business-decoupling.md`: decoupling KYC (`KycProfile`) and business ownership from the `MERCHANT` role
- `docs/security-audit.md`: original audit and findings (SEC-01 to SEC-08)
- `docs/security-sec-01-admin-registration.md` … `security-sec-07-cors.md`: per-finding fixes
- `docs/rate-limiting.md`: all rate-limit layers
- `docs/docs-cleanup.md`: documentation drift cleanup (blacklist comments, `README.md`, spec 0001)
- `docs/rate-limit-otp-atomic-cooldown.md`, `docs/rate-limit-login-lockout.md`, `docs/rate-limit-email-otp.md`
- `docs/specs/0001-email-verification-and-password-reset/`: email verification and password reset spec
- `AGENTS.md`: coding standards for this repo

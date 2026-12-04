# Moani Backend

Backend API for **Moani**, a Cameroon-focused fintech application. It handles identity and onboarding (`USER`, `ADMIN`), phone OTP registration (SMS and WhatsApp), JWT authentication with Redis-backed token revocation, email verification, multi-step password reset, user profile management, lazy `KycProfile` verification, and Tier 1 business ownership.

> Full architecture, database schema, endpoints, and security documentation live in [`docs/Alldoc.md`](./docs/Alldoc.md).

---

## Tech Stack

- **Framework:** NestJS 11 (Express adapter), TypeScript 5
- **ORM & Database:** Prisma 7 (`@prisma/adapter-pg`, generated client in `generated/prisma`) + PostgreSQL (Supabase)
- **Cache & Rate Limiting:** Redis (`ioredis` / Upstash) + `@nestjs/throttler`
- **Auth & Security:** `@nestjs/jwt`, `passport-jwt`, `bcrypt`, `helmet`, AES-256-GCM encryption (`EncryptionService`), `class-validator`, `class-transformer`
- **Messaging:** Africa's Talking (SMS & WhatsApp), Resend (email)
- **Testing:** Jest 30, `ts-jest`, Supertest

---

## Local Setup

```bash
git clone <repo-url>
cd MOANI
npm install
cp .env.example .env
```

Generate a 32-byte base64 key for `ENCRYPTION_KEY`:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

---

## Environment Variables

See [`.env.example`](./.env.example) for the complete list and example values.

### Required to Boot & Run

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Runtime PostgreSQL connection string (direct or session-mode) used by `PrismaService` |
| `MIGRATE_URL` | Direct/session-mode PostgreSQL connection string used by Prisma CLI (`prisma.config.ts`, never a transaction pooler) |
| `REDIS_URL` | Redis connection string (`ioredis`) for OTPs, rate limits, lockouts, and token blacklist |
| `JWT_SECRET` | Secret for signing and verifying JWT access and password-reset tokens |
| `ENCRYPTION_KEY` | Base64-encoded 32-byte key for AES-256-GCM encryption of `KycProfile.idDocumentNumber` and `Business.taxId` |

### Required in Production (`NODE_ENV=production`)

| Variable | Purpose |
|---|---|
| `PUBLIC_BASE_URL` | `https://` origin used by the 308 HTTP-to-HTTPS redirect middleware |
| `AT_API_KEY`, `AT_USERNAME` | Africa's Talking credentials (set `OTP_CONSOLE_FALLBACK=true` if providers are not live yet; otherwise production fails closed with 503) |
| `RESEND_API_KEY`, `RESEND_FROM_EMAIL` | Resend credentials for email OTP and password-reset emails |

Optional/admin variables documented in [`.env.example`](./.env.example) and [`docs/Alldoc.md`](./docs/Alldoc.md) include `PORT`, `JWT_EXPIRES_IN`, `CORS_ORIGINS`, `FRONTEND_URL`, `OTP_TTL_MINUTES`, `OTP_CONSOLE_FALLBACK`, and `SEED_ADMIN_*`.

---

## Database Migrations & Admin Bootstrap

Generate the Prisma client and apply all migrations (requires `MIGRATE_URL` in `.env`):

```bash
npx prisma generate
npx prisma migrate deploy
```

Bootstrap the first `ADMIN` account (idempotent; refuses to promote an existing `USER`):

```bash
export SEED_ADMIN_EMAIL="admin@example.com"
export SEED_ADMIN_PHONE="+237670000001"
export SEED_ADMIN_PASSWORD="YourStrongPassword1"
export SEED_ADMIN_FULL_NAME="Root Admin"

npm run seed:admin
```

Subsequent admins can be created via `POST /auth/admin/register` by an authenticated `ADMIN`.

---

## NPM Scripts

| Command | Description |
|---|---|
| `npm run start:dev` | Start NestJS in watch mode |
| `npm run build` | Run `prisma generate && nest build` |
| `npm run start:prod` | Run `npx prisma migrate deploy && node dist/src/main.js` |
| `npm run lint` | Run ESLint with `--fix` across `src/` and `test/` |
| `npm run format` | Format `src/` and `test/` with Prettier |
| `npm test` | Run Jest unit tests (`src/**/*.spec.ts`) |
| `npm run test:e2e` | Run Jest e2e tests (`test/*.e2e-spec.ts`) |
| `npm run test:cov` | Run unit tests with coverage report |
| `npm run seed:admin` | Create the initial `ADMIN` user + `AdminProfile` |
| `npm run backfill:kyc-encryption` | Dry-run encryption backfill for legacy plaintext KYC/KYB identifiers (`-- --apply` to write) |
| `npm run backfill:email-lowercase` | Dry-run lowercase normalization for legacy `users.email` rows (`-- --apply` to write; skips case collisions) |

---

## Documentation

- [`docs/Alldoc.md`](./docs/Alldoc.md) — Complete system reference (architecture, schema, API endpoints, security controls, tests)
- [`docs/specs/`](./docs/specs/) — Feature specifications and verification checklists

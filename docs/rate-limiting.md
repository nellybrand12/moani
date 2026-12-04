# Rate Limiting

> Last updated: 2026-11-12  
> Status: **Live in production**

## Overview

The Moani backend uses a multi-layer rate limiting strategy:

1. **Per-IP throttling** via `@nestjs/throttler` — applied globally, with per-endpoint overrides for sensitive auth routes.
2. **Atomic per-identifier cooldowns (90s)** at the service layer — using Redis `SET key 1 EX 90 NX` before sending to prevent concurrent duplicate sends.
3. **Per-identifier hourly caps (5 / hour)** at the service layer — using Redis `INCR otp-hourly:<identifier>` + `EXPIRE 3600` to cap total OTP / reset dispatches per phone or email regardless of IP rotation.
4. **Per-identifier login failure lockout (5 failures / 15 min)** at the service layer — using Redis `INCR login-fail:<normalized phone or email>` + `EXPIRE 900` to lock out brute-force attempts per identifier while raising the per-IP login cap to 20 / 15 min for shared carrier NATs.

All layers are independent and apply simultaneously.

---

## Dependencies

| Dependency | Purpose |
|---|---|
| `@nestjs/throttler` ^6.5 | Express-level per-IP rate limiting |
| `ioredis` (via `REDIS_CLIENT`) | Atomic 90s cooldowns, 5/hr per-identifier caps, and token blacklist (`bl:<sha256>`) |
| Express `trust proxy` = 1 | Ensures `req.ip` reflects the real client behind Railway's proxy |

---

## Global Configuration

- **Baseline limit:** 100 requests / 60 seconds per IP
- **Applied via:** `APP_GUARD` (ThrottlerGuard) in `AppModule` — every route inherits this unless overridden or skipped
- **Storage:** In-memory (default). Must move to Redis/Upstash if scaling to multiple instances.

### Trust Proxy

```ts
// main.ts
app.set('trust proxy', 1);
```

Railway sits behind a reverse proxy. Without this, all requests appear to come from the same internal IP, making rate limiting either useless or overly aggressive.

---

## Per-Endpoint Limits (Per-IP)

### Auth Endpoints (stricter overrides)

| Endpoint | Limit | Window | Why |
|---|---|---|---|
| `POST /auth/otp/send` | 3 | 15 min | Protects SMS costs (Africa's Talking). Most critical limit. |
| `POST /auth/login` | 20 | 15 min | Accommodates shared carrier IPs while per-identifier lockout (`login-fail:<id>`) stops brute-force after 5 failures |
| `POST /auth/password-reset/initiate` | 3 | 15 min | Prevents reset session spam |
| `POST /auth/password-reset/method` | 3 | 15 min | Triggers SMS/email delivery |
| `POST /auth/password-reset/verify-otp` | 5 | 15 min | Limits OTP guessing per IP (service layer also enforces 5 per session) |
| `POST /auth/password-reset/complete` | 3 | 15 min | Prevents password-change replay |

### Excluded Endpoints

| Endpoint | Why |
|---|---|
| `GET /health` | Railway health probes must never be throttled |

### All Other Endpoints

Inherit the global 100 req / 60s limit.

---

## Atomic OTP Resend Cooldown (90 seconds)

**Separate from the per-IP throttler.** Enforced via `acquireAtomicCooldown()` in `src/auth/otp-rate-limit.util.ts`.

### How it works

1. **Before** generating or sending an OTP, the service atomically acquires the cooldown lock:
   ```
   SET <cooldownKey> "1" EX 90 NX
   ```
   - `OtpService`: key `otp-cooldown:<phone>`, TTL 90s
   - `PasswordResetService`: key `pwd-reset-cooldown:<sessionId>`, TTL 90s
2. If `SET ... NX` returns `null` (lock already held by an earlier or concurrent request), the service reads `redis.ttl(cooldownKey)` and throws **409 Conflict**:

```json
{
  "statusCode": 409,
  "message": "Please wait before requesting another code.",
  "retryAfterSeconds": 47
}
```

3. If the downstream send fails, the service immediately deletes the cooldown key (`DEL <cooldownKey>`) so a failed send never locks the user out.

### Why 409, not 429

- **429** is used for rate limiting (per-IP throttler and the 5/hour per-phone cap).
- **409** is used for the 90-second resend cooldown — the mobile app uses `retryAfterSeconds` to render an inline countdown timer ("Resend in 0:47").

---

## Per-Identifier Hourly Cap (5 per hour)

Enforced via `enforceHourlyCap()` in `src/auth/otp-rate-limit.util.ts` across `OtpService` and `PasswordResetService`:

1. Increments `otp-hourly:<identifier>` (`INCR`).
2. On the first increment (`count === 1`), sets `EXPIRE otp-hourly:<identifier> 3600`.
3. When `count > 5`, queries `TTL otp-hourly:<identifier>` and throws `OtpHourlyLimitException` (**429 Too Many Requests**) with a `Retry-After` header equal to the remaining TTL.

---

## Per-Identifier Login Lockout (5 failures / 15 minutes)

Enforced in `AuthService.login()` (`src/auth/auth.service.ts`):

1. Identifier is normalized (`phone` trimmed/whitespace-stripped, `email` trimmed and lowercased) into Redis key `login-fail:<normalized phone or email>`.
2. Each failed login (including unknown identifiers, to prevent account enumeration) increments `INCR login-fail:<id>` and sets `EXPIRE 900` on first increment.
3. On the 5th failure (`count >= 5`), an `AuditLog` entry (`LOGIN_IDENTIFIER_LOCKED`) is written and `LoginLockoutException` (**429 Too Many Requests**) is thrown with `Retry-After` set from the Redis key TTL until the key expires.
4. A successful login before lockout deletes `login-fail:<id>` (`DEL`), resetting the failure count.

---

## OTP Verify Attempt Limits

These are enforced at the service layer (not the throttler) so the OTP itself gets invalidated after too many wrong guesses:

| Service | Max attempts | On exceed |
|---|---|---|
| `OtpService` (phone OTP) | 5 | Redis key deleted — code invalidated, must request new OTP |
| `PasswordResetService` | 5 | Session consumed (`usedAt` set) — must restart the reset flow |
| `EmailOtpService` | 5 | Redis key deleted — same as phone OTP |

These are **in addition to** the per-IP throttler limits.

---

## 429 Response Format

When the per-IP throttler or per-identifier hourly cap rejects a request, `ThrottlerExceptionFilter` returns:

```json
{
  "statusCode": 429,
  "message": "Too many requests. Please try again later.",
  "retryAfter": 60
}
```

With the HTTP header: `Retry-After: <retryAfter>` (60s for `@nestjs/throttler`, or the exact Redis TTL in seconds for `OtpHourlyLimitException`).

---

## Scaling Notes

1. Per-phone/session 90s cooldowns, 5/hr caps, and `TokenBlacklistService` all use Redis (`REDIS_CLIENT`) and work across multiple replicas.
2. `@nestjs/throttler` per-IP limits still use default in-memory storage; switch to `ThrottlerStorageRedisService` if scaling to multiple Railway replicas.

---

## Files Changed

| File | What |
|---|---|
| `src/main.ts` | `trust proxy`, global `ThrottlerExceptionFilter` |
| `src/app.module.ts` | Global 100/min throttle, `APP_GUARD` |
| `src/app.controller.ts` | `@SkipThrottle()` on health check |
| `src/auth/auth.controller.ts` | Per-endpoint `@Throttle` overrides (15-min windows) |
| `src/auth/otp-rate-limit.util.ts` | Shared atomic `SET ... EX 90 NX` cooldown & 5/hr `INCR` + `EXPIRE 3600` helpers |
| `src/auth/otp.service.ts` | Atomic 90s cooldown + rollback on failure + 5/hr per-phone cap |
| `src/auth/password-reset.service.ts` | Atomic 90s cooldown + rollback on failure + 5/hr per-identifier cap |
| `src/common/filters/throttler-exception.filter.ts` | Custom 429 filter with dynamic `Retry-After` header |
| `src/auth/otp.service.spec.ts` | Concurrency (`Promise.all`), rollback, and 6th-send 429 unit tests |
| `src/auth/throttle.spec.ts` | Integration throttle & `Retry-After` header tests |

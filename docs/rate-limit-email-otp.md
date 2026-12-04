# Rate Limiting for Email Verification OTP (`EmailOtpService`)

> Date: 2026-12-04
> Scope: `src/auth/email-otp.service.ts`, `src/auth/otp-rate-limit.util.ts`

## Problem

`EmailOtpService.send(userId, email)` (triggered by `PATCH /users/:id` when a user changes their email address) previously had neither a resend cooldown nor a per-user hourly cap, allowing repeated or concurrent requests to spam Resend email delivery.

---

## Solution

`EmailOtpService.send()` now reuses the same shared primitives from `src/auth/otp-rate-limit.util.ts` (`acquireAtomicCooldown` and `enforceHourlyCap`) used by `OtpService`:

1. **Atomic 90-second cooldown (`email-otp-cooldown:<userId>`):**
   - Before generating or sending an email OTP, executes `SET email-otp-cooldown:<userId> "1" EX 90 NX`.
   - If the key already exists (`SET ... NX` returns `null`), queries `TTL` and throws `409 ConflictException` with `{ statusCode: 409, message: 'Please wait before requesting another code.', retryAfterSeconds }`.
2. **Per-user hourly cap (`email-otp-hourly:<userId>`, max 5 sends / hour):**
   - Executes `INCR email-otp-hourly:<userId>` and sets `EXPIRE 3600` on the first increment (`count === 1`).
   - On the 6th send within an hour (`count > 5`), throws `OtpHourlyLimitException` (`429 Too Many Requests`, formatted with `Retry-After` by `ThrottlerExceptionFilter`).
3. **Cooldown rollback on failure:**
   - The hourly cap check, OTP storage, and `MailService.send()` call are wrapped in `try { ... } catch (err) { await this.redis.del(cdKey); throw err; }`.
   - If `MailService.send()` fails or the hourly cap triggers, `email-otp-cooldown:<userId>` is deleted so the user can retry without hitting a 90-second lockout.

---

## Tests

Covered in `src/auth/email-otp.service.spec.ts`:
- Atomic `SET email-otp-cooldown:<userId> 1 EX 90 NX` before sending.
- Concurrent sends via `Promise.allSettled`: one succeeds, one rejects with `409 ConflictException` (`retryAfterSeconds: 90`).
- 6th send in an hour throws `OtpHourlyLimitException` (`429`) with `retryAfter: 3600` and rolls back the cooldown key.
- Failed `MailService.send()` deletes `email-otp-cooldown:<userId>` so an immediate retry succeeds.

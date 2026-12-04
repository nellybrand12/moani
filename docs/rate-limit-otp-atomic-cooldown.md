# Atomic OTP Cooldown & Per-Identifier Hourly Cap

## Problem
Previously, `OtpService.send()` and `PasswordResetService.chooseMethod()` checked `redis.ttl(cooldownKey)` before sending an OTP and only set `redis.set(cooldownKey, '1', 'EX', 90)` **after** the SMS/WhatsApp send completed. Under concurrent requests (`Promise.all`), two requests could both observe `ttl <= 0` and dispatch duplicate SMS messages before either set the cooldown key. Additionally, there was no per-phone/per-identifier hourly cap independent of IP addresses (allowing an attacker rotating IPs to trigger unlimited OTPs to a single phone number every 90 seconds).

## Fix

### 1. Atomic Cooldown Lock Before Send (`SET key 1 EX 90 NX`)
Implemented in `src/auth/otp-rate-limit.util.ts` (`acquireAtomicCooldown`) and applied to both `OtpService` and `PasswordResetService`:
1. Before generating or dispatching an OTP, the service executes:
   ```
   SET <cooldownKey> "1" EX 90 NX
   ```
   - `OtpService`: `otp-cooldown:<phone>`
   - `PasswordResetService`: `pwd-reset-cooldown:<sessionId>`
2. If Redis returns `null` (key already exists), the service queries `TTL <cooldownKey>` and throws `409 ConflictException` with `{ statusCode: 409, message: 'Please wait before requesting another code.', retryAfterSeconds }`.
3. If the downstream send (or hourly cap check) throws an error, the `catch` block immediately executes `DEL <cooldownKey>` so a failed send never locks the user out.

### 2. Per-Identifier Hourly Cap (`otp-hourly:<identifier>`, Max 5 / Hour)
Implemented in `src/auth/otp-rate-limit.util.ts` (`enforceHourlyCap`):
1. Executes `INCR otp-hourly:<identifier>`.
2. On the first increment (`count === 1`), sets `EXPIRE otp-hourly:<identifier> 3600`.
3. When `count > 5`, queries `TTL otp-hourly:<identifier>` and throws `OtpHourlyLimitException` (`429 Too Many Requests`).
4. `ThrottlerExceptionFilter` (`src/common/filters/throttler-exception.filter.ts`) formats `OtpHourlyLimitException` responses with the `Retry-After: <ttl>` HTTP header and JSON body `{ statusCode: 429, message, retryAfter: <ttl> }`.
5. Applied across:
   - `OtpService.send(phone)` → `otp-hourly:<phone>`
   - `PasswordResetService.initiate(phoneNumber)` → `otp-hourly:<phoneNumber>`
   - `PasswordResetService.chooseMethod(..., 'OTP')` → `otp-hourly:<phone>`
   - `PasswordResetService.chooseMethod(..., 'EMAIL_LINK')` → `otp-hourly:<email>`

### 3. Existing Per-IP Throttler Untouched
All `@Throttle` decorators and global `ThrottlerGuard` limits remain unchanged.

## Tests
- `src/auth/otp.service.spec.ts`
  - Two concurrent `service.send(phone)` calls via `Promise.allSettled` produce exactly one success and one `409 ConflictException`.
  - A failed SMS send deletes `otp-cooldown:<phone>` so an immediate retry succeeds.
  - The 6th send within an hour throws `429` (`OtpHourlyLimitException`) with `retryAfter` from the key TTL.
- `src/auth/password-reset.service.spec.ts`
  - Verifies concurrent `chooseMethod(..., 'OTP')` calls, cooldown rollback on failed SMS, and the 6th request in an hour returning `429`.
- `src/auth/throttle.spec.ts`
  - Verifies HTTP `429` response and dynamic `Retry-After` header from `ThrottlerExceptionFilter`.


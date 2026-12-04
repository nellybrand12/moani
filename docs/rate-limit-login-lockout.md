# Per-Identifier Login Lockout & Carrier-IP Throttle Adjustment

## Problem
`POST /auth/login` previously relied solely on a per-IP throttle of 5 requests per 15 minutes (`@Throttle({ default: { limit: 5, ttl: 900_000 } })`). This created two problems:
1. **Shared Carrier NAT (CGNAT) Lockouts:** Mobile carrier gateways in Cameroon share public IPv4 addresses across many unrelated users; 5 login attempts across an entire carrier IP within 15 minutes could block legitimate users.
2. **Distributed Credential Stuffing:** An attacker rotating IPs could make unlimited login attempts against a single phone number or email address without triggering an account-level lockout.

## Fix

### 1. Per-Identifier Redis Counter (`login-fail:<normalized phone or email>`)
Implemented in `AuthService.login()` (`src/auth/auth.service.ts`) and `src/auth/otp-rate-limit.util.ts`:
- **Normalization (`normalizeLoginIdentifier`):**
  - Phone numbers: trimmed with internal whitespace removed (e.g. `+237670000001`).
  - Email addresses: trimmed and lowercased (e.g. `jane@example.com`).
- **Pre-Check:** Before querying the database, checks `GET login-fail:<id>`. If the count is already `>= 5`, queries `TTL login-fail:<id>` and throws `LoginLockoutException` (`429 Too Many Requests` with `Retry-After` header set to the remaining TTL).
- **On Failed Login:** Increments `INCR login-fail:<id>` and sets `EXPIRE login-fail:<id> 900` (15 minutes) on the first increment (`count === 1`).
- **On 5th Failure:** Throws `LoginLockoutException` (`429 Too Many Requests` with `Retry-After` from the key TTL) and records an `AuditLog` entry.
- **On Successful Login:** Deletes `DEL login-fail:<id>` so the counter resets immediately.

### 2. Anti-Enumeration Parity for Unknown Identifiers
Failed login attempts for unknown phone numbers or email addresses increment `login-fail:<id>` on the exact same schedule (returning `401 Invalid credentials` on attempts 1–4 and `429 Too Many Requests` on attempt 5+), ensuring the endpoint cannot be used to distinguish registered accounts from unregistered ones.

### 3. Audit Log Entry on Lockout
When an identifier reaches 5 failures (`count === 5`), `AuditLogService.log()` writes an entry:
- `action`: `'LOGIN_IDENTIFIER_LOCKED'`
- `actorUserId`: `user.id` (or `'anonymous'` if the identifier does not belong to a known user)
- `targetType`: `'User'` (or `'LoginIdentifier'`)
- `targetId`: `user.id` (or normalized identifier)
- `metadata`: `{ identifier, failures: 5, lockoutSeconds }`

### 4. Per-IP Login Throttle Raised to 20 / 15 Minutes
In `src/auth/auth.controller.ts`, `@Throttle` on `POST /auth/login` was raised from `5` to `20` requests per 15 minutes (`900_000` ms) per IP so users behind shared carrier IPs are not locked out by unrelated traffic.

## Tests
- `src/auth/auth.service.spec.ts`
  - Lockout on 5th failed attempt (`429` with `Retry-After` and `AuditLog` entry written).
  - Counter reset (`DEL`) on successful login before 5 failures.
  - Identical `401` and `429` responses for unknown vs. known identifiers.
- `src/auth/throttle.spec.ts`
  - Verifies the new 20 requests / 15 minutes per-IP limit on `POST /auth/login`.


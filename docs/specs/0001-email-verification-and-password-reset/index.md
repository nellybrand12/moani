# 0001. Email Verification and Multi-Channel Password Reset

**Date**: 2026-08-15 (updated 2026-12-04 to reflect the implemented session flow)
**Status**: Implemented

## Summary

Logged-in users can add and verify an email address by receiving a 6-digit OTP to that address (`email-otp:<userId>` in Redis, with 90-second cooldown and 5/hour cap). Users who forget their password follow a multi-step, anti-enumeration session flow under `/auth/password-reset/*` backed by the `PasswordResetSession` PostgreSQL table and short-lived JWTs (`resetSessionId` and single-use `resetToken`). Verification converges from either SMS OTP or an emailed reset link onto a single `POST /auth/password-reset/complete` endpoint, which updates the password, blacklists the `resetToken` in Redis, and sends a confirmation notification.

## Context

The app verifies phone numbers at registration. Email is optional at signup or added later via `PATCH /users/:id`, so it must be confirmed before being trusted for security-sensitive recovery. Users who forget their password need a recovery flow that supports SMS OTP (always available via verified phone) and email link (only when `isEmailVerified === true`) without leaking whether a phone number or verified email exists on an account.

## Requirements

**User stories**:
- As a logged-in user, I want to verify my email address so that I can use it as a reset channel and prove ownership.
- As a user who has forgotten their password, I want to reset my password via SMS OTP or a verified email link without exposing account details to unauthenticated callers.

**Acceptance criteria**:
- **AC-1**: When a logged-in user updates their email via `PATCH /users/:id` (with a normalized address that differs from the current one), `isEmailVerified` is set to `false` and a 6-digit OTP is sent to the new email address (`EmailOtpService.send`, subject to a 90 s cooldown and 5/hour cap).
- **AC-2**: `POST /auth/email/verify` with a valid OTP sets `isEmailVerified: true` on the user. A wrong or expired OTP returns `401`. Calling with no email set on the account returns `400`.
- **AC-3**: `POST /auth/password-reset/initiate` accepts `{ phoneNumber }` and always returns `200 { resetSessionId }`, creating a `PasswordResetSession` row for known accounts or issuing a ghost JWT (`sub: null`) for unknown phones (anti-enumeration). Rate-limited to 3 req / 15 min per IP and 5/hour per phone.
- **AC-4**: `POST /auth/password-reset/method` accepts `{ resetSessionId, method: 'OTP' | 'EMAIL_LINK' }` and always returns `200 { message: "If eligible, we've sent a code/link." }`. `OTP` delivers a 6-digit SMS code (with atomic 90 s per-session cooldown `409` and 5/hour cap `429`). `EMAIL_LINK` sends `${FRONTEND_URL}/reset-password/email?token=<rawToken>&sessionId=<sessionId>` **only** if `user.email && user.isEmailVerified`; otherwise it silently no-ops.
- **AC-5**: Verification converges onto `resetToken`:
  - `POST /auth/password-reset/verify-otp` accepts `{ resetSessionId, otp }`, caps wrong attempts at 5 (locking/consuming the session on the 5th failure), consumes the session (`usedAt`), and returns `200 { resetToken }`.
  - `GET /auth/password-reset/email/verify?sessionId=...&token=...` validates the hashed email token, consumes the session (`usedAt`), and returns `200 { resetToken }`.
- **AC-6**: `POST /auth/password-reset/complete` accepts `{ resetToken, newPassword, confirmPassword }`. It verifies the single-use `resetToken` JWT (`type: 'pwd-reset-token'`), checks that the session has `usedAt` set and is unexpired, validates password match and policy (≥8 chars, lowercase, uppercase, digit), hashes and writes the new `passwordHash`, revokes `resetToken` in the Redis-backed `TokenBlacklistService`, and sends a "password changed" SMS (plus email if verified).
- **AC-7**: Replaying a consumed `resetToken` or an expired/invalid token returns `401`.
- **AC-8**: IP rate limits apply on `/auth/password-reset/initiate` (3/15 min), `/method` (3/15 min), `/verify-otp` (5/15 min), and `/complete` (3/15 min).

## Decision & Architecture

1. **Email verification OTP (Redis-only):**
   - `email-otp:<userId>` stores `{ codeHash, attempts }` (bcrypt, TTL `OTP_TTL_MINUTES`, default 10 min, max 5 failed attempts).
   - `email-otp-cooldown:<userId>` enforces an atomic 90-second cooldown (`SET ... EX 90 NX` → `409` with `retryAfterSeconds`; deleted on send failure).
   - `email-otp-hourly:<userId>` enforces 5 sends per hour (`429` with `Retry-After`).
2. **Multi-step password reset (`PasswordResetSession` + two JWT stages + Redis):**
   - `PasswordResetSession` (PostgreSQL `password_reset_sessions`) stores `userId`, `method` (`OTP | EMAIL_LINK`), bcrypt-hashed `otpHash` / `emailTokenHash`, `attempts`, `expiresAt`, and `usedAt`.
   - `resetSessionId` JWT (`type: 'pwd-reset-session'`, `PASSWORD_RESET_SESSION_TTL_MINUTES` default 10 min) encodes `sub: sessionId` or `sub: null` (ghost session).
   - `resetToken` JWT (`type: 'pwd-reset-token'`, `PASSWORD_RESET_TOKEN_TTL_SECONDS` default 300 s) is issued after OTP or email link verification and blacklisted in Redis (`bl:<sha256(jwt)>`) upon completion.
   - `pwd-reset-cooldown:<sessionId>` (90 s) and `otp-hourly:<phone|email>` (5/hour) prevent SMS/email flooding.

**API surface**:

| Endpoint | Method | Inputs | Outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `/auth/email/verify` | POST | `{ otp }` | `{ message }` | Bearer JWT | 400 no email, 401 invalid/expired/locked OTP |
| `/auth/password-reset/initiate` | POST | `{ phoneNumber }` | `{ resetSessionId }` | Public (3/15m IP) | 429 hourly/IP cap |
| `/auth/password-reset/method` | POST | `{ resetSessionId, method }` | `{ message }` | Public (3/15m IP) | 401 invalid/expired session, 409 cooldown, 429 cap |
| `/auth/password-reset/verify-otp` | POST | `{ resetSessionId, otp }` | `{ resetToken }` | Public (5/15m IP) | 401 wrong OTP / locked (5 attempts) / wrong method |
| `/auth/password-reset/email/verify` | GET | `?sessionId&token` | `{ resetToken }` | Public | 401 invalid/expired link |
| `/auth/password-reset/complete` | POST | `{ resetToken, newPassword, confirmPassword }` | `{ message }` | Public (3/15m IP) | 400 mismatch/policy, 401 invalid/expired/replayed token |

**Configuration**:
- `FRONTEND_URL`: Base URL for email reset links (`${FRONTEND_URL}/reset-password/email?token=...&sessionId=...`, default `http://localhost:3000`).
- `PASSWORD_RESET_SESSION_TTL_MINUTES` (default `10`), `PASSWORD_RESET_TOKEN_TTL_SECONDS` (default `300`), `OTP_TTL_MINUTES` (default `10`).
- `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `AT_API_KEY`, `AT_USERNAME`, `AT_SENDER_ID`, `OTP_CONSOLE_FALLBACK`.

## Security & Invariants

- Ghost sessions (`sub: null`) return identical `200` shapes on `initiate` and `method` to prevent phone and verified-email enumeration.
- All secrets (`otpHash`, `emailTokenHash`, `codeHash`) are stored as bcrypt hashes (10 rounds), never plaintext.
- `TokenBlacklistService` stores revoked `resetToken` hashes in Redis (`bl:<sha256(jwt)>`) and fails closed on Redis errors so single-use reset tokens cannot be replayed across instances.
- Sensitive delivery logs (OTPs and reset links) are emitted only when `OTP_CONSOLE_FALLBACK=true`; production throws `503` if no provider is configured and fallback is off.

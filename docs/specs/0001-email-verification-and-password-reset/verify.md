# Verify: Email Verification + Password Reset · spec 0001 · updated 2026-12-04
_Steps derived from spec 0001 acceptance criteria for the implemented `/auth/password-reset/*` session flow._

## Setup

- Server is running (`npm run start:dev`)
- At least one registered user exists
- All steps use `http://localhost:3000` as the base URL

---

## Manual / API steps

### Email verification flow (AC-1, AC-2)

- [ ] Log in to get a JWT: `POST /auth/login` → save `accessToken` → AC-2
- [ ] PATCH email: `PATCH /users/:id` with `{ "email": "YourTest@Example.com" }` (Bearer token) → `200`, `email` normalized to `"yourtest@example.com"`, `isEmailVerified: false` → AC-1
- [ ] Repeat `PATCH /users/:id` with a different email within 90 s → `409 Conflict` with `retryAfterSeconds` → AC-1
- [ ] Extract the 6-digit code from the email / dev log (`OTP_CONSOLE_FALLBACK=true`)
- [ ] Submit OTP: `POST /auth/email/verify` `{ "otp": "<code>" }` (Bearer token) → `200 { message }` → AC-2
- [ ] Confirm: `GET /auth/me` (Bearer token) → `isEmailVerified: true` → AC-2
- [ ] Replay OTP: `POST /auth/email/verify` with the same code again → `401` (code consumed) → AC-2

### Email verify — failure cases

- [ ] `POST /auth/email/verify` with no Bearer token → `401 Unauthorized` → AC-2
- [ ] `POST /auth/email/verify` with a wrong OTP (`"000000"`) → `401 Invalid OTP` → AC-2
- [ ] `POST /auth/email/verify` with no email set on account → `400` → AC-2

---

### Password reset — SMS OTP path (AC-3, AC-4, AC-5, AC-6, AC-7, AC-8)

- [ ] Step 1: `POST /auth/password-reset/initiate` `{ "phoneNumber": "<registered_phone>" }` → `200 { resetSessionId }` → AC-3
- [ ] Step 2: `POST /auth/password-reset/method` `{ "resetSessionId": "<id>", "method": "OTP" }` → `200 { message: "If eligible, we've sent a code/link." }` → AC-4
- [ ] Repeat Step 2 within 90 s → `409 Conflict` with `retryAfterSeconds` → AC-4
- [ ] Extract the 6-digit SMS OTP from SMS / dev log
- [ ] Step 3a: `POST /auth/password-reset/verify-otp` `{ "resetSessionId": "<id>", "otp": "<code>" }` → `200 { resetToken }` → AC-5
- [ ] Step 4: `POST /auth/password-reset/complete` `{ "resetToken": "<resetToken>", "newPassword": "NewPass99", "confirmPassword": "NewPass99" }` → `200 { message }` → AC-6
- [ ] Log in with new password: `POST /auth/login` with `NewPass99` → `200` with JWT → AC-6

### Password reset — email link path (AC-4, AC-5)

- [ ] With `isEmailVerified: false`: `POST /auth/password-reset/method` `{ "resetSessionId": "<id>", "method": "EMAIL_LINK" }` → `200` generic message, **no email sent** (silent no-op) → AC-4
- [ ] Set `isEmailVerified: true` via email OTP flow above, initiate a new session, then call `method: "EMAIL_LINK"` → `200` + email link `${FRONTEND_URL}/reset-password/email?token=...&sessionId=...` → AC-4
- [ ] Step 3b: `GET /auth/password-reset/email/verify?sessionId=<id>&token=<token>` → `200 { resetToken }` → AC-5
- [ ] Complete via `POST /auth/password-reset/complete` → `200 { message }` → AC-6

### Attempt cap, token replay & anti-enumeration (AC-3, AC-5, AC-7, AC-8)

- [ ] Submit 5 wrong OTPs to `POST /auth/password-reset/verify-otp` → 5th attempt locks/consumes the session; subsequent valid OTP returns `401` → AC-5
- [ ] After `POST /auth/password-reset/complete`, replay the same `resetToken` → `401` (blacklisted in Redis + session consumed) → AC-7
- [ ] `POST /auth/password-reset/initiate` with an unregistered phone → `200 { resetSessionId }` (ghost session), followed by `method` → `200` generic message → AC-3, AC-4
- [ ] Send 4 rapid requests to `POST /auth/password-reset/initiate` → 4th request returns `429 Too Many Requests` with `Retry-After` header → AC-8

### Password policy (AC-6)

- [ ] `POST /auth/password-reset/complete` with `newPassword: "short"` (< 8 chars) → `400` → AC-6
- [ ] `POST /auth/password-reset/complete` with `newPassword: "alllowercase1"` (no uppercase) → `400` → AC-6
- [ ] `POST /auth/password-reset/complete` with `newPassword: "NoDigitHere"` (no digit) → `400` → AC-6
- [ ] `POST /auth/password-reset/complete` with mismatched passwords → `400 Passwords do not match.` → AC-6

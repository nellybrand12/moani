# SEC-03 — OTP, Message & Reset-Link Logging Hygiene

## Problem
`SmsService` (`src/notifications/sms.service.ts`), `WhatsappService` (`src/notifications/whatsapp.service.ts`), and `MailService` (`src/lib/mail/mail.service.ts`) unconditionally wrote raw OTP codes, SMS/WhatsApp message bodies, and password-reset links to application logs whenever a delivery provider was unconfigured (stub mode) or failed at runtime (fallback mode).

## Fix
All three services now share a single helper (`src/common/logging/delivery-fallback.util.ts`) governed by the `OTP_CONSOLE_FALLBACK` environment variable (default `false`):

| Provider State | `NODE_ENV` | `OTP_CONSOLE_FALLBACK` | Behavior |
|----------------|-----------|------------------------|----------|
| Unconfigured (stub) | `production` | `false` (default) | Throws `503 ServiceUnavailableException` instead of silently stubbing. |
| Unconfigured (stub) | non-production | `false` (default) | Logs only the flow label, masked recipient (`***123` or `u***@domain.com`), and `(delivery is stubbed; sensitive content redacted)`. |
| Unconfigured (stub) | any | `true` | Logs the full OTP code, message body, or password-reset link to console. |
| Configured, runtime error (fallback) | any | `false` (default) | Logs only the flow label, masked recipient, and `(delivery failed; sensitive content redacted)` without crashing the request. |
| Configured, runtime error (fallback) | any | `true` | Logs the full OTP code, message body, or password-reset link to console without crashing the request. |

### Startup Warning
When `NODE_ENV === 'production'` and `OTP_CONSOLE_FALLBACK=true`, each service logs a `[SECURITY WARNING]` on startup indicating that plaintext OTPs, message bodies, and reset links will be emitted to console logs.

### Password-Reset Flows
Password-reset OTP and email-link flows use the exact same shared fallback behavior via `SmsService.sendOtp`, `SmsService.send`, and `MailService.send`.

## Railway Deployment Note
> [!IMPORTANT]
> **Railway requires `OTP_CONSOLE_FALLBACK=true` until Africa's Talking is live in production.**
> Because `NODE_ENV=production` on Railway now throws `503 ServiceUnavailableException` when Africa's Talking or Resend credentials are not yet configured and `OTP_CONSOLE_FALLBACK` is `false`, keep `OTP_CONSOLE_FALLBACK=true` in Railway's service variables during staging/pre-launch testing. Once live Africa's Talking credentials (`AT_API_KEY`, `AT_USERNAME`) are configured and verified, remove `OTP_CONSOLE_FALLBACK` (or set it to `false`).

## Tests
`src/notifications/sms.service.spec.ts` covers every combination of `OTP_CONSOLE_FALLBACK` (`true` / `false`), `NODE_ENV` (`production` / non-production), and provider state (unconfigured stub vs. configured runtime failure) across `SmsService`, `WhatsappService`, and `MailService`.

Run with:
```bash
npx jest src/notifications/sms.service.spec.ts
```


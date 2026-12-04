# SEC-02 — Helmet Security Headers & HTTPS Enforcement

## Problem
`src/main.ts` configured `app.set('trust proxy', 1)` for Railway's reverse proxy, but did not apply `helmet` security headers (including `Strict-Transport-Security`) or enforce HTTPS redirects when requests arrived over plain HTTP.

## Fix
| Area | Change |
|------|--------|
| Security Headers | Installed `helmet` and applied it in `src/main.ts` with `hsts: { maxAge: 31536000, includeSubDomains: true, preload: false }`. |
| HTTPS Redirect | In production only (`NODE_ENV === 'production'`), added middleware after `trust proxy` that responds with `308 Permanent Redirect` whenever `req.protocol !== 'https'`. |
| Open-Redirect Protection | Redirect targets are built strictly from the `PUBLIC_BASE_URL` environment variable (`${baseOrigin}${req.originalUrl}`), never from `req.headers.host`. |
| Health Probe Exemption | `GET /health` is exempt from HTTPS redirection so internal/automated container probes over HTTP return `200 OK`. |

## Environment Variable: `PUBLIC_BASE_URL`
Required when `NODE_ENV=production`. Must be a valid `https://` origin (trailing slashes are stripped automatically).

```env
PUBLIC_BASE_URL=https://api.moani.app
```

If `NODE_ENV=production` and `PUBLIC_BASE_URL` is missing or does not start with `https://`, startup fails immediately with an explicit error rather than falling back to untrusted request headers.

## Tests
- `test/helmet-https.e2e-spec.ts`
  - `GET /health` over simulated HTTP (`X-Forwarded-Proto: http`) returns `200`.
  - Other routes over simulated HTTP return `308` redirecting to `PUBLIC_BASE_URL` (ignoring any `Host` header).
  - Security headers (`Strict-Transport-Security: max-age=31536000; includeSubDomains`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`) are present on responses.

Run with:
```bash
npm run test:e2e -- helmet-https
```


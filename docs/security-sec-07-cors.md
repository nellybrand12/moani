# SEC-07 — Strict Allowlist CORS Configuration

## Problem
`src/main.ts` previously had no CORS configuration. When browser-based clients (such as the upcoming admin web dashboard) are introduced, an explicit allowlist is needed without exposing the API to arbitrary cross-origin websites or wildcard (`*`) credentialed requests.

## Fix
Updated `configureSecurity()` in `src/main.ts`:
1. Reads `CORS_ORIGINS` from environment variables as a comma-separated list of origins (whitespace and trailing slashes are normalized).
2. **When `CORS_ORIGINS` is unset or empty:** `app.enableCors()` is **not** called at all. Native mobile clients do not use browser CORS, so cross-origin browser requests remain disabled by default.
3. **When `CORS_ORIGINS` is set:**
   - Rejects startup if `*` is present (`CORS_ORIGINS must not contain a wildcard ("*") when credentials are enabled`).
   - Calls `app.enableCors({ origin: ..., credentials: true })` matching incoming `Origin` headers strictly against the parsed `Set` of allowlisted origins.
   - Disallowed origins receive no `Access-Control-Allow-Origin` header.

## Admin Web Dashboard Note
> [!IMPORTANT]
> When deploying the **admin web dashboard** (local dev, staging, or production), its exact origin(s) must be added to `CORS_ORIGINS` in the backend's environment variables:
> ```env
> CORS_ORIGINS=https://admin.moani.app,https://staging-admin.moani.app
> ```

## Tests
- `test/helmet-https.e2e-spec.ts` (`SEC-07: CORS allowlist (CORS_ORIGINS)`)
  - Verifies no `Access-Control-Allow-Origin` header is emitted when `CORS_ORIGINS` is unset.
  - Verifies `Access-Control-Allow-Origin` and `Access-Control-Allow-Credentials: true` are returned for allowlisted origins and omitted for disallowed origins.
  - Verifies startup throws an error if `*` is included in `CORS_ORIGINS`.

Run with:
```bash
npm run test:e2e -- helmet-https
```


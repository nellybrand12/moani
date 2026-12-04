# SEC-05 — Redis-Backed Token Blacklist

## Problem
`TokenBlacklistService` (`src/lib/token-blacklist/token-blacklist.service.ts`) previously stored revoked JWTs in a process-scoped JavaScript `Map` with `setTimeout` cleanup timers. Any container restart or deployment cleared the blacklist, and in a multi-replica deployment a token revoked on one instance remained valid on others until natural expiration.

## Fix
| Area | Change |
|------|--------|
| Storage | Replaced the in-memory `Map` and `setTimeout` timers with the shared `@Global()` `REDIS_CLIENT` (`ioredis`). |
| Key & TTL | Revoked tokens are stored under `bl:<sha256(token)>` with value `"1"` and `EX <ttlSeconds>` equal to the token's remaining lifetime (`Math.ceil(ttlMs / 1000)`). |
| Expired Tokens | If `ttlMs <= 0` (the token is already expired), `revoke()` skips the Redis write entirely. |
| Fail-Closed Check | If Redis throws an error during `isRevoked(token)`, the service logs the error and throws `401 UnauthorizedException` rather than allowing potentially revoked tokens through. |
| Guard Integration | `JwtAuthGuard.canActivate` awaits `this.blacklist.isRevoked(token)` before delegating to Passport's JWT validation. |

## Public Interface
`TokenBlacklistService` retains the same method signatures (`revoke(token: string, ttlMs: number)` and `isRevoked(token: string)`), returning promises under the hood while preserving caller semantics in `AuthService`, `PasswordResetService`, and `JwtAuthGuard`.

## Tests
- `src/lib/token-blacklist/token-blacklist.service.spec.ts`
  - Writes `bl:<sha256(token)>` with `"1"` and `EX` matching remaining lifetime in seconds.
  - Skips Redis write when `ttlMs <= 0`.
  - Returns `true` for revoked tokens and `false` for active tokens.
  - Verifies that a blacklisted token is still rejected after creating a brand-new `TokenBlacklistService` instance.
  - Verifies fail-closed behavior (`401 UnauthorizedException` + error log) when Redis errors during `isRevoked`.

Run with:
```bash
npx jest src/lib/token-blacklist/token-blacklist.service.spec.ts
```


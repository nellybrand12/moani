# Documentation Drift Cleanup

> Date: 2026-12-04
> Scope: `src/auth/auth.controller.ts`, `src/auth/password-reset.service.ts`, `README.md`, `docs/specs/0001-email-verification-and-password-reset/`, `docs/Alldoc.md`

## Summary

Resolved the remaining documentation drift items across source comments, project README, feature spec `0001`, and `docs/Alldoc.md` without changing any runtime behavior.

---

## Changes

1. **Token blacklist comments (`src/auth/auth.controller.ts`, `src/auth/password-reset.service.ts`):**
   - Updated `AuthController.logout()` JSDoc from "in-memory blacklist" to "Redis-backed blacklist (`bl:<sha256(jwt)>`)".
   - Updated `PasswordResetService.complete()` JSDoc to remove the outdated in-memory / single-instance caveat and reflect that `TokenBlacklistService` revokes `resetToken` via Redis across instances.
2. **Project README (`README.md`):**
   - Replaced the default NestJS starter README with Moani-specific documentation: overview, tech stack, local setup, required environment variables (referencing `.env.example` and `ENCRYPTION_KEY` generation), Prisma migration & `npm run seed:admin` instructions, all `npm` scripts, and links to `docs/Alldoc.md` and `docs/specs/`.
3. **Feature Spec 0001 (`docs/specs/0001-email-verification-and-password-reset/`):**
   - Updated both `index.md` and `verify.md` from the superseded `/auth/password/request` and `/auth/password/confirm` design to the implemented multi-step `/auth/password-reset/*` session flow (`initiate`, `method`, `verify-otp`, `email/verify`, `complete`), `PasswordResetSession` table, ghost sessions, Redis rate-limit keys, and Redis-backed `resetToken` blacklisting.
4. **Master Documentation (`docs/Alldoc.md`):**
   - Removed the resolved stale-comments, spec-drift, and `README.md` items from §14 "Known issues to address", and linked `docs/docs-cleanup.md` in §15.

# SEC-06 — Defensive Defined-Value Check in `UserAccessGuard`

## Problem
In `src/common/guards/user-access.guard.ts`, ownership was checked with:
```ts
if (user?.role === Role.ADMIN || user?.id === paramId) {
  return true;
}
```
If `user?.id` was `undefined` (e.g. a route missing `JwtAuthGuard`) and `paramId` was `undefined` (e.g. `UserAccessGuard` accidentally applied to a route without an `:id` parameter), `undefined === undefined` evaluated to `true` and granted access.

## Fix
Updated `src/common/guards/user-access.guard.ts` to explicitly verify that both `user?.id` and `paramId` are truthy before comparing equality:
```ts
const isOwner = Boolean(user?.id && paramId && user.id === paramId);

if (user?.role === Role.ADMIN || isOwner) {
  return true;
}
```

## Tests
- `src/common/guards/user-access.guard.spec.ts`
  - Added unit test verifying that `canActivate` throws `ForbiddenException` when both `user?.id` and `paramId` are `undefined`.

Run with:
```bash
npx jest src/common/guards/user-access.guard.spec.ts
```


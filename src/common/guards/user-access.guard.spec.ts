import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Role } from '../../../generated/prisma/client';
import { UserAccessGuard } from './user-access.guard';

function makeContext(
  userId: string | undefined,
  role: Role | undefined,
  paramId: string | undefined,
): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({
        user:
          userId === undefined && role === undefined
            ? undefined
            : { id: userId, role },
        params: paramId === undefined ? {} : { id: paramId },
      }),
    }),
  } as unknown as ExecutionContext;
}

describe('UserAccessGuard', () => {
  let guard: UserAccessGuard;

  beforeEach(() => {
    guard = new UserAccessGuard();
  });

  it('allows ADMIN to access any :id', () => {
    expect(
      guard.canActivate(makeContext('admin-id', Role.ADMIN, 'other-user-id')),
    ).toBe(true);
  });

  it('allows a USER to access their own :id', () => {
    expect(guard.canActivate(makeContext('user-1', Role.USER, 'user-1'))).toBe(
      true,
    );
  });

  it('throws ForbiddenException when USER tries to access another :id', () => {
    expect(() =>
      guard.canActivate(makeContext('user-1', Role.USER, 'user-2')),
    ).toThrow(ForbiddenException);
  });

  it('throws ForbiddenException when both user.id and paramId are undefined (SEC-06)', () => {
    expect(() =>
      guard.canActivate(makeContext(undefined, Role.USER, undefined)),
    ).toThrow(ForbiddenException);
    expect(() =>
      guard.canActivate(makeContext(undefined, undefined, undefined)),
    ).toThrow(ForbiddenException);
  });
});

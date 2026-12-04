import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { KycStatus, Role } from '../../../generated/prisma/client';
import type { PrismaService } from '../../lib/database/prisma/prisma.service';
import { KycVerifiedGuard } from './kyc-verified.guard';

function makeContext(user?: { id: string; role: Role }): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ user }),
    }),
  } as unknown as ExecutionContext;
}

describe('KycVerifiedGuard', () => {
  let guard: KycVerifiedGuard;
  let findUnique: jest.Mock;

  beforeEach(() => {
    findUnique = jest.fn();
    const prisma = {
      db: {
        kycProfile: {
          findUnique,
        },
      },
    } as unknown as PrismaService;
    guard = new KycVerifiedGuard(prisma);
  });

  it('returns true when user has kycStatus VERIFIED regardless of role (USER)', async () => {
    findUnique.mockResolvedValue({ kycStatus: KycStatus.VERIFIED });

    await expect(
      guard.canActivate(makeContext({ id: 'user-1', role: Role.USER })),
    ).resolves.toBe(true);
    expect(findUnique).toHaveBeenCalledWith({
      where: { userId: 'user-1' },
      select: { kycStatus: true },
    });
  });

  it('returns true when user has kycStatus VERIFIED with ADMIN role', async () => {
    findUnique.mockResolvedValue({ kycStatus: KycStatus.VERIFIED });

    await expect(
      guard.canActivate(makeContext({ id: 'admin-1', role: Role.ADMIN })),
    ).resolves.toBe(true);
  });

  it('throws ForbiddenException when KycProfile does not exist', async () => {
    findUnique.mockResolvedValue(null);

    await expect(
      guard.canActivate(makeContext({ id: 'user-1', role: Role.USER })),
    ).rejects.toThrow(ForbiddenException);
  });

  it('throws ForbiddenException when kycStatus is PENDING', async () => {
    findUnique.mockResolvedValue({ kycStatus: KycStatus.PENDING });

    await expect(
      guard.canActivate(makeContext({ id: 'user-1', role: Role.USER })),
    ).rejects.toThrow(ForbiddenException);
  });

  it('throws ForbiddenException when kycStatus is REJECTED', async () => {
    findUnique.mockResolvedValue({ kycStatus: KycStatus.REJECTED });

    await expect(
      guard.canActivate(makeContext({ id: 'user-1', role: Role.USER })),
    ).rejects.toThrow(ForbiddenException);
  });

  it('throws ForbiddenException when request.user is missing', async () => {
    await expect(guard.canActivate(makeContext(undefined))).rejects.toThrow(
      ForbiddenException,
    );
    expect(findUnique).not.toHaveBeenCalled();
  });
});

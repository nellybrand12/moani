import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Role } from '../../../generated/prisma/client';
import type { PrismaService } from '../../lib/database/prisma/prisma.service';
import type { JwtPayload } from '../interfaces/jwt-payload.interface';
import { JwtStrategy } from './jwt.strategy';

describe('JwtStrategy', () => {
  let strategy: JwtStrategy;
  let findUnique: jest.Mock;

  beforeEach(() => {
    findUnique = jest.fn();
    const config = {
      getOrThrow: jest.fn().mockReturnValue('test-jwt-secret'),
    } as unknown as ConfigService;
    const prisma = {
      db: {
        user: { findUnique },
      },
    } as unknown as PrismaService;

    strategy = new JwtStrategy(config, prisma);
  });

  it('re-reads the user from the DB so an old token with role MERCHANT authenticates as USER', async () => {
    findUnique.mockResolvedValue({ id: 'user-1', role: Role.USER });

    // Simulate a pre-migration JWT whose payload carried the removed role claim.
    const legacyPayload = {
      sub: 'user-1',
      role: 'MERCHANT',
    } as unknown as JwtPayload;

    const authUser = await strategy.validate(legacyPayload);

    expect(findUnique).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      select: { id: true, role: true },
    });
    expect(authUser).toEqual({ id: 'user-1', role: Role.USER });
  });

  it('throws UnauthorizedException when the user no longer exists', async () => {
    findUnique.mockResolvedValue(null);

    await expect(
      strategy.validate({ sub: 'deleted-user', role: Role.USER }),
    ).rejects.toThrow(UnauthorizedException);
  });
});

import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { KycStatus } from '../../../generated/prisma/client';
import { PrismaService } from '../../lib/database/prisma/prisma.service';

interface RequestUser {
  id: string;
}

/**
 * KycVerifiedGuard — allows only authenticated users whose KycProfile has
 * kycStatus === VERIFIED, regardless of user.role.
 *
 * Assumes JwtAuthGuard has already run and populated request.user.
 */
@Injectable()
export class KycVerifiedGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{ user?: RequestUser }>();
    const userId = req.user?.id;

    if (!userId) {
      throw new ForbiddenException(
        'Your KYC must be verified before you can add a business. Current status: PENDING',
      );
    }

    const profile = await this.prisma.db.kycProfile.findUnique({
      where: { userId },
      select: { kycStatus: true },
    });

    if (!profile || profile.kycStatus !== KycStatus.VERIFIED) {
      const status = profile?.kycStatus ?? KycStatus.PENDING;
      throw new ForbiddenException(
        `Your KYC must be verified before you can add a business. Current status: ${status}`,
      );
    }

    return true;
  }
}

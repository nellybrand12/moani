import { Injectable, NotFoundException } from '@nestjs/common';
import { EncryptionService } from '../../lib/crypto/encryption.service';
import { PrismaService } from '../../lib/database/prisma/prisma.service';

/**
 * AdminService — admin-specific Prisma queries and KYC/KYB review helpers.
 *
 * Decrypts `KycProfile.idDocumentNumber` and `Business.taxId`
 * exclusively when an admin KYC/KYB review requires them (SEC-04).
 */
@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly encryption: EncryptionService,
  ) {}

  /** Returns the AdminProfile for a given userId, or throws 404. */
  async findProfile(userId: string) {
    const profile = await this.prisma.db.adminProfile.findUnique({
      where: { userId },
    });

    if (!profile) {
      throw new NotFoundException(`Admin profile not found for user ${userId}`);
    }

    return profile;
  }

  /**
   * Returns a KycProfile for admin KYC review, decrypting
   * `idDocumentNumber` on demand.
   */
  async getKycProfileForReview(userId: string) {
    const profile = await this.prisma.db.kycProfile.findUnique({
      where: { userId },
    });

    if (!profile) {
      throw new NotFoundException(`KYC profile not found for user ${userId}`);
    }

    return {
      ...profile,
      idDocumentNumber:
        profile.idDocumentNumber &&
        this.encryption.isEncrypted(profile.idDocumentNumber)
          ? this.encryption.decrypt(profile.idDocumentNumber)
          : profile.idDocumentNumber,
    };
  }

  /**
   * Returns a Business for admin KYB review, decrypting `taxId` on demand.
   */
  async getBusinessForKybReview(businessId: string) {
    const business = await this.prisma.db.business.findUnique({
      where: { id: businessId },
    });

    if (!business) {
      throw new NotFoundException(`Business not found: ${businessId}`);
    }

    return {
      ...business,
      taxId:
        business.taxId && this.encryption.isEncrypted(business.taxId)
          ? this.encryption.decrypt(business.taxId)
          : business.taxId,
    };
  }
}

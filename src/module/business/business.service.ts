import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EncryptionService } from '../../lib/crypto/encryption.service';
import { PrismaService } from '../../lib/database/prisma/prisma.service';
import { normalizeEmail } from '../../common/utils/email.util';
import type { IdDocumentType } from '../../../generated/prisma/client';
import type { AddBusinessDto } from './dto/add-business.dto';
import { BusinessEntity } from './entities/business.entity';
import { KycProfileEntity } from './entities/kyc-profile.entity';

/**
 * BusinessService — business and KYC profile management for any authenticated user.
 *
 * Sensitive fields (`KycProfile.idDocumentNumber` and `Business.taxId`)
 * are encrypted with AES-256-GCM (`EncryptionService`) before writing to the
 * database, never logged, and excluded from user-facing API responses via
 * `KycProfileEntity` and `BusinessEntity` (SEC-04).
 */
@Injectable()
export class BusinessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly encryption: EncryptionService,
  ) {}

  /**
   * Creates a new business for the authenticated user.
   *
   * Enforces: KycProfile.kycStatus must be VERIFIED (returns 403 otherwise).
   * If `taxId` is provided (e.g. Tier 2), encrypts it before persisting.
   */
  async addBusiness(
    ownerId: string,
    dto: AddBusinessDto & { taxId?: string | null },
  ): Promise<BusinessEntity> {
    const profile = await this.prisma.db.kycProfile.findUnique({
      where: { userId: ownerId },
      select: { kycStatus: true },
    });

    if (!profile || profile.kycStatus !== 'VERIFIED') {
      throw new ForbiddenException(
        'Your KYC must be verified before you can add a business. ' +
          `Current status: ${profile?.kycStatus ?? 'PENDING'}`,
      );
    }

    const encryptedTaxId = dto.taxId
      ? this.encryption.encrypt(dto.taxId)
      : null;

    const business = await this.prisma.db.business.create({
      data: {
        ownerId,
        businessName: dto.businessName,
        businessType: dto.businessType,
        businessEmail: dto.businessEmail
          ? normalizeEmail(dto.businessEmail)
          : null,
        businessPhone: dto.businessPhone ?? null,
        address: dto.address,
        city: dto.city,
        taxId: encryptedTaxId,
      },
    });

    return new BusinessEntity(business);
  }

  /**
   * Updates (or lazily creates) the user's KYC document details, encrypting
   * `idDocumentNumber` on write and returning a sanitized `KycProfileEntity`.
   */
  async updateKycDocument(
    userId: string,
    input: {
      idDocumentType: IdDocumentType;
      idDocumentNumber: string;
      idDocumentUrl?: string | null;
    },
  ): Promise<KycProfileEntity> {
    const encryptedDocNumber = this.encryption.encrypt(input.idDocumentNumber);
    const now = new Date();

    const updated = await this.prisma.db.kycProfile.upsert({
      where: { userId },
      create: {
        userId,
        idDocumentType: input.idDocumentType,
        idDocumentNumber: encryptedDocNumber,
        ...(input.idDocumentUrl !== undefined
          ? { idDocumentUrl: input.idDocumentUrl }
          : {}),
        kycSubmittedAt: now,
      },
      update: {
        idDocumentType: input.idDocumentType,
        idDocumentNumber: encryptedDocNumber,
        ...(input.idDocumentUrl !== undefined
          ? { idDocumentUrl: input.idDocumentUrl }
          : {}),
        kycSubmittedAt: now,
      },
    });

    return new KycProfileEntity(updated);
  }

  /**
   * Updates a business's taxId (e.g. for Tier 2 KYB), encrypting on write
   * and returning a sanitized `BusinessEntity`.
   */
  async updateBusinessTaxId(
    ownerId: string,
    businessId: string,
    taxId: string,
  ): Promise<BusinessEntity> {
    const business = await this.prisma.db.business.findFirst({
      where: { id: businessId, ownerId },
    });

    if (!business) {
      throw new NotFoundException('Business not found');
    }

    const updated = await this.prisma.db.business.update({
      where: { id: businessId },
      data: { taxId: this.encryption.encrypt(taxId) },
    });

    return new BusinessEntity(updated);
  }

  /** Returns all businesses owned by the given user (with `taxId` excluded). */
  async findBusinessesByOwner(ownerId: string): Promise<BusinessEntity[]> {
    const businesses = await this.prisma.db.business.findMany({
      where: { ownerId },
      orderBy: { createdAt: 'desc' },
    });
    return businesses.map((b) => new BusinessEntity(b));
  }

  /**
   * Returns the KycProfile for a given userId (with `idDocumentNumber` excluded),
   * creating it lazily on first access if one does not yet exist.
   */
  async findProfile(userId: string): Promise<KycProfileEntity> {
    const existing = await this.prisma.db.kycProfile.findUnique({
      where: { userId },
    });

    const profile =
      existing ??
      (await this.prisma.db.kycProfile.upsert({
        where: { userId },
        create: { userId },
        update: {},
      }));

    return new KycProfileEntity(profile);
  }
}

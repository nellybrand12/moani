import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { randomBytes } from 'crypto';
import { IdDocumentType, KycStatus } from '../../../generated/prisma/client';
import { EncryptionService } from '../../lib/crypto/encryption.service';
import { PrismaService } from '../../lib/database/prisma/prisma.service';
import { AdminService } from './admin.service';

const makeEncryptionService = () => {
  const b64Key = randomBytes(32).toString('base64');
  const config = {
    getOrThrow: jest.fn().mockReturnValue(b64Key),
  } as unknown as ConfigService;
  return new EncryptionService(config);
};

describe('AdminService', () => {
  let service: AdminService;
  let encryption: EncryptionService;
  let adminFindUnique: jest.Mock;
  let kycFindUnique: jest.Mock;
  let businessFindUnique: jest.Mock;

  beforeEach(async () => {
    encryption = makeEncryptionService();
    adminFindUnique = jest.fn();
    kycFindUnique = jest.fn();
    businessFindUnique = jest.fn();

    const prismaMock = {
      db: {
        adminProfile: { findUnique: adminFindUnique },
        kycProfile: { findUnique: kycFindUnique },
        business: { findUnique: businessFindUnique },
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AdminService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: EncryptionService, useValue: encryption },
      ],
    }).compile();

    service = module.get(AdminService);
  });

  describe('getKycProfileForReview', () => {
    it('returns KycProfile with decrypted idDocumentNumber', async () => {
      const encrypted = encryption.encrypt('CM-NID-123456');
      kycFindUnique.mockResolvedValue({
        id: 'kyc-1',
        userId: 'user-1',
        idDocumentType: IdDocumentType.NATIONAL_ID,
        idDocumentNumber: encrypted,
        idDocumentUrl: 'kyc/user-1/doc.jpg',
        kycStatus: KycStatus.PENDING,
        kycSubmittedAt: new Date(),
        kycVerifiedAt: null,
        verifiedByAdminId: null,
      });

      const result = await service.getKycProfileForReview('user-1');

      expect(kycFindUnique).toHaveBeenCalledWith({
        where: { userId: 'user-1' },
      });
      expect(result.idDocumentNumber).toBe('CM-NID-123456');
    });

    it('throws NotFoundException when KycProfile does not exist', async () => {
      kycFindUnique.mockResolvedValue(null);

      await expect(service.getKycProfileForReview('user-404')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('getBusinessForKybReview', () => {
    it('returns Business with decrypted taxId', async () => {
      const encrypted = encryption.encrypt('TAX-998877');
      businessFindUnique.mockResolvedValue({
        id: 'biz-1',
        ownerId: 'user-1',
        businessName: 'Moani Shop',
        taxId: encrypted,
      });

      const result = await service.getBusinessForKybReview('biz-1');

      expect(result.taxId).toBe('TAX-998877');
    });

    it('throws NotFoundException when Business does not exist', async () => {
      businessFindUnique.mockResolvedValue(null);

      await expect(service.getBusinessForKybReview('biz-404')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('findProfile', () => {
    it('returns AdminProfile or throws NotFoundException', async () => {
      adminFindUnique.mockResolvedValue(null);
      await expect(service.findProfile('admin-404')).rejects.toThrow(
        NotFoundException,
      );

      const adminProfile = { id: 'ap-1', userId: 'admin-1' };
      adminFindUnique.mockResolvedValue(adminProfile);
      await expect(service.findProfile('admin-1')).resolves.toEqual(
        adminProfile,
      );
    });
  });
});

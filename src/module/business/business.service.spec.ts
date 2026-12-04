import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { instanceToPlain } from 'class-transformer';
import { randomBytes } from 'crypto';
import {
  BusinessType,
  IdDocumentType,
  KycStatus,
} from '../../../generated/prisma/client';
import { EncryptionService } from '../../lib/crypto/encryption.service';
import { PrismaService } from '../../lib/database/prisma/prisma.service';
import { BusinessService } from './business.service';
import { BusinessEntity } from './entities/business.entity';
import { KycProfileEntity } from './entities/kyc-profile.entity';

const makeEncryptionService = () => {
  const b64Key = randomBytes(32).toString('base64');
  const config = {
    getOrThrow: jest.fn().mockReturnValue(b64Key),
  } as unknown as ConfigService;
  return new EncryptionService(config);
};

describe('BusinessService', () => {
  let service: BusinessService;
  let encryption: EncryptionService;
  let kycFindUnique: jest.Mock;
  let kycUpsert: jest.Mock;
  let businessCreate: jest.Mock;
  let businessFindFirst: jest.Mock;
  let businessFindMany: jest.Mock;
  let businessUpdate: jest.Mock;

  beforeEach(async () => {
    encryption = makeEncryptionService();
    kycFindUnique = jest.fn();
    kycUpsert = jest.fn();
    businessCreate = jest.fn();
    businessFindFirst = jest.fn();
    businessFindMany = jest.fn();
    businessUpdate = jest.fn();

    const prismaMock = {
      db: {
        kycProfile: {
          findUnique: kycFindUnique,
          upsert: kycUpsert,
        },
        business: {
          create: businessCreate,
          findFirst: businessFindFirst,
          findMany: businessFindMany,
          update: businessUpdate,
        },
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BusinessService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: EncryptionService, useValue: encryption },
      ],
    }).compile();

    service = module.get(BusinessService);
  });

  describe('findProfile (lazy KycProfile creation)', () => {
    it('lazily creates a PENDING KycProfile on first access and excludes idDocumentNumber', async () => {
      const created = {
        id: 'kyc-1',
        userId: 'user-1',
        idDocumentType: null,
        idDocumentNumber: null,
        idDocumentUrl: null,
        kycStatus: KycStatus.PENDING,
        kycSubmittedAt: null,
        kycVerifiedAt: null,
        verifiedByAdminId: null,
      };
      kycFindUnique.mockResolvedValue(null);
      kycUpsert.mockResolvedValue(created);

      const entity = await service.findProfile('user-1');

      expect(entity).toBeInstanceOf(KycProfileEntity);
      expect(kycUpsert).toHaveBeenCalledWith({
        where: { userId: 'user-1' },
        create: { userId: 'user-1' },
        update: {},
      });
      const plain = instanceToPlain(entity);
      expect(plain).not.toHaveProperty('idDocumentNumber');
      expect(plain).toMatchObject({
        id: 'kyc-1',
        userId: 'user-1',
        kycStatus: KycStatus.PENDING,
      });
    });

    it('returns an existing KycProfile without calling upsert', async () => {
      const existing = {
        id: 'kyc-1',
        userId: 'user-1',
        idDocumentType: IdDocumentType.NATIONAL_ID,
        idDocumentNumber: encryption.encrypt('CM-12345'),
        idDocumentUrl: 'kyc/user-1/id.jpg',
        kycStatus: KycStatus.VERIFIED,
        kycSubmittedAt: new Date(),
        kycVerifiedAt: new Date(),
        verifiedByAdminId: 'admin-1',
      };
      kycFindUnique.mockResolvedValue(existing);

      const entity = await service.findProfile('user-1');

      expect(kycUpsert).not.toHaveBeenCalled();
      expect(entity).toBeInstanceOf(KycProfileEntity);
      expect(instanceToPlain(entity)).not.toHaveProperty('idDocumentNumber');
    });
  });

  describe('updateKycDocument', () => {
    it('lazily upserts KycProfile, encrypts idDocumentNumber with AES-256-GCM, and excludes it from serialized output', async () => {
      kycUpsert.mockImplementation(({ create }: { create: any }) =>
        Promise.resolve({
          id: 'kyc-1',
          kycStatus: KycStatus.PENDING,
          kycVerifiedAt: null,
          verifiedByAdminId: null,
          idDocumentUrl: null,
          ...(create as Record<string, unknown>),
        }),
      );

      const result = await service.updateKycDocument('user-2', {
        idDocumentType: IdDocumentType.NATIONAL_ID,
        idDocumentNumber: 'NID-99887766',
        idDocumentUrl: 'kyc/user-2/id.jpg',
      });

      expect(kycUpsert).toHaveBeenCalledTimes(1);
      const callArgs = (
        kycUpsert.mock.calls[0] as [
          {
            create: { idDocumentNumber: string; userId: string };
            update: { idDocumentNumber: string };
          },
        ]
      )[0];
      expect(callArgs.create.userId).toBe('user-2');
      expect(callArgs.create.idDocumentNumber).toMatch(/^v1:/);
      expect(encryption.decrypt(callArgs.create.idDocumentNumber)).toBe(
        'NID-99887766',
      );
      expect(callArgs.update.idDocumentNumber).toMatch(/^v1:/);

      const plain = instanceToPlain(result);
      expect(plain).not.toHaveProperty('idDocumentNumber');
    });
  });

  describe('addBusiness', () => {
    const dto = {
      businessName: 'Moani Market',
      businessType: BusinessType.RETAIL,
      address: 'Rue Joss',
      city: 'Douala',
    };

    it('throws ForbiddenException (403) when KycProfile does not exist', async () => {
      kycFindUnique.mockResolvedValue(null);

      await expect(service.addBusiness('user-1', dto)).rejects.toThrow(
        ForbiddenException,
      );
      expect(businessCreate).not.toHaveBeenCalled();
    });

    it('throws ForbiddenException (403) when kycStatus is PENDING or REJECTED', async () => {
      kycFindUnique.mockResolvedValue({ kycStatus: KycStatus.PENDING });
      await expect(service.addBusiness('user-1', dto)).rejects.toThrow(
        ForbiddenException,
      );

      kycFindUnique.mockResolvedValue({ kycStatus: KycStatus.REJECTED });
      await expect(service.addBusiness('user-1', dto)).rejects.toThrow(
        ForbiddenException,
      );
      expect(businessCreate).not.toHaveBeenCalled();
    });

    it('creates business when kycStatus is VERIFIED, encrypts taxId, and excludes taxId from serialized response', async () => {
      kycFindUnique.mockResolvedValue({ kycStatus: KycStatus.VERIFIED });
      businessCreate.mockImplementation(({ data }: { data: any }) =>
        Promise.resolve({
          id: 'biz-1',
          tier: 'TIER_1',
          registrationNumber: null,
          registrationDocumentUrl: null,
          verificationStatus: 'PENDING',
          operationalStatus: 'ACTIVE',
          verifiedAt: null,
          verifiedByAdminId: null,
          createdAt: new Date(),
          ...(data as Record<string, unknown>),
        }),
      );

      const entity = await service.addBusiness('user-1', {
        ...dto,
        taxId: 'M0123456789A',
      });

      expect(entity).toBeInstanceOf(BusinessEntity);
      const createCall = (
        businessCreate.mock.calls[0] as [{ data: { taxId: string } }]
      )[0];
      expect(createCall.data.taxId).toMatch(/^v1:/);
      expect(encryption.decrypt(createCall.data.taxId)).toBe('M0123456789A');

      const plain = instanceToPlain(entity);
      expect(plain).not.toHaveProperty('taxId');
      expect(plain).toMatchObject({
        id: 'biz-1',
        ownerId: 'user-1',
        businessName: 'Moani Market',
      });
    });
  });

  describe('updateBusinessTaxId & findBusinessesByOwner', () => {
    it('throws NotFoundException when updating taxId for a missing or unowned business', async () => {
      businessFindFirst.mockResolvedValue(null);

      await expect(
        service.updateBusinessTaxId('user-1', 'biz-missing', 'TAX-123'),
      ).rejects.toThrow(NotFoundException);
    });

    it('encrypts taxId on update and excludes it from serialized BusinessEntity', async () => {
      businessFindFirst.mockResolvedValue({ id: 'biz-1', ownerId: 'user-1' });
      businessUpdate.mockImplementation(
        ({ data }: { data: { taxId: string } }) =>
          Promise.resolve({
            id: 'biz-1',
            ownerId: 'user-1',
            businessName: 'Moani Market',
            businessType: BusinessType.RETAIL,
            businessEmail: null,
            businessPhone: null,
            address: 'Akwa',
            city: 'Douala',
            tier: 'TIER_2',
            registrationNumber: null,
            registrationDocumentUrl: null,
            taxId: data.taxId,
            verificationStatus: 'PENDING',
            operationalStatus: 'ACTIVE',
            verifiedAt: null,
            verifiedByAdminId: null,
            createdAt: new Date(),
          }),
      );

      const entity = await service.updateBusinessTaxId(
        'user-1',
        'biz-1',
        'TAX-999',
      );
      const updateCall = (
        businessUpdate.mock.calls[0] as [{ data: { taxId: string } }]
      )[0];
      expect(updateCall.data.taxId).toMatch(/^v1:/);
      expect(encryption.decrypt(updateCall.data.taxId)).toBe('TAX-999');
      expect(instanceToPlain(entity)).not.toHaveProperty('taxId');
    });

    it('findBusinessesByOwner returns BusinessEntity[] with taxId excluded', async () => {
      businessFindMany.mockResolvedValue([
        {
          id: 'biz-1',
          ownerId: 'user-1',
          businessName: 'Shop A',
          businessType: BusinessType.RETAIL,
          businessEmail: null,
          businessPhone: null,
          address: 'Akwa',
          city: 'Douala',
          tier: 'TIER_1',
          registrationNumber: null,
          registrationDocumentUrl: null,
          taxId: encryption.encrypt('TAX-SECRET'),
          verificationStatus: 'PENDING',
          operationalStatus: 'ACTIVE',
          verifiedAt: null,
          verifiedByAdminId: null,
          createdAt: new Date(),
        },
      ]);

      const result = await service.findBusinessesByOwner('user-1');

      expect(result).toHaveLength(1);
      expect(result[0]).toBeInstanceOf(BusinessEntity);
      expect(instanceToPlain(result[0])).not.toHaveProperty('taxId');
    });
  });
});

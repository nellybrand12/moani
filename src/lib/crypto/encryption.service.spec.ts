import { ClassSerializerInterceptor } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { instanceToPlain } from 'class-transformer';
import { randomBytes } from 'crypto';
import { backfillKycEncryption } from '../../../scripts/backfill-kyc-encryption';
import { BusinessEntity } from '../../module/business/entities/business.entity';
import { KycProfileEntity } from '../../module/business/entities/kyc-profile.entity';
import { EncryptionService } from './encryption.service';

const makeService = (keyBytes = randomBytes(32)) => {
  const b64Key = keyBytes.toString('base64');
  const config = {
    getOrThrow: jest.fn((name: string) => {
      if (name === 'ENCRYPTION_KEY') return b64Key;
      throw new Error(`Unexpected key: ${name}`);
    }),
  } as unknown as ConfigService;

  return new EncryptionService(config);
};

describe('EncryptionService & KYC Backfill (SEC-04)', () => {
  describe('key validation', () => {
    it('reads ENCRYPTION_KEY via ConfigService.getOrThrow and rejects keys that do not decode to 32 bytes', () => {
      const shortKey = randomBytes(16).toString('base64');
      const getOrThrow = jest.fn().mockReturnValue(shortKey);
      const config = { getOrThrow } as unknown as ConfigService;

      expect(() => new EncryptionService(config)).toThrow(/32 bytes/);
      expect(getOrThrow).toHaveBeenCalledWith('ENCRYPTION_KEY');
    });
  });

  describe('round trip & format', () => {
    it('encrypts to "v1:<iv>:<tag>:<data>" and round-trips back to the original plaintext', () => {
      const service = makeService();
      const plaintext = 'CM-NID-1995-00841923';

      const ciphertext = service.encrypt(plaintext);

      expect(ciphertext).toMatch(
        /^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/,
      );
      expect(ciphertext).not.toContain(plaintext);
      expect(service.decrypt(ciphertext)).toBe(plaintext);
    });

    it('produces distinct ciphertexts (fresh random IV) for identical plaintexts', () => {
      const service = makeService();
      const c1 = service.encrypt('M09218490123X');
      const c2 = service.encrypt('M09218490123X');

      expect(c1).not.toBe(c2);
      expect(service.decrypt(c1)).toBe('M09218490123X');
      expect(service.decrypt(c2)).toBe('M09218490123X');
    });
  });

  describe('tamper detection & wrong key failure', () => {
    it('throws when ciphertext data segment is tampered with', () => {
      const service = makeService();
      const ciphertext = service.encrypt('CM-PASSPORT-889900');
      const [v, iv, tag, data] = ciphertext.split(':');
      const buf = Buffer.from(data, 'base64');
      buf[0] ^= 0xff; // flip bits in ciphertext
      const tampered = `${v}:${iv}:${tag}:${buf.toString('base64')}`;

      expect(() => service.decrypt(tampered)).toThrow();
    });

    it('throws when GCM authentication tag is tampered with', () => {
      const service = makeService();
      const ciphertext = service.encrypt('CM-PASSPORT-889900');
      const [v, iv, tag, data] = ciphertext.split(':');
      const tagBuf = Buffer.from(tag, 'base64');
      tagBuf[0] ^= 0xff;
      const tampered = `${v}:${iv}:${tagBuf.toString('base64')}:${data}`;

      expect(() => service.decrypt(tampered)).toThrow();
    });

    it('throws when decrypting with a different 32-byte key', () => {
      const serviceA = makeService(randomBytes(32));
      const serviceB = makeService(randomBytes(32));

      const ciphertext = serviceA.encrypt('TAX-ID-9928374');

      expect(() => serviceB.decrypt(ciphertext)).toThrow();
    });
  });

  describe('response serialization exclusion', () => {
    it('excludes idDocumentNumber from KycProfileEntity and taxId from BusinessEntity', () => {
      expect(ClassSerializerInterceptor).toBeDefined();
      expect(Reflector).toBeDefined();

      const profileEntity = new KycProfileEntity({
        id: 'p1',
        userId: 'u1',
        idDocumentType: 'NATIONAL_ID',
        idDocumentNumber: 'v1:iv:tag:secret',
        idDocumentUrl: 'kyc/u1/id-front.jpg',
        kycStatus: 'PENDING',
        kycSubmittedAt: new Date(),
        kycVerifiedAt: null,
        verifiedByAdminId: null,
      });

      const businessEntity = new BusinessEntity({
        id: 'b1',
        ownerId: 'u1',
        businessName: 'Moani Shop',
        businessType: 'RETAIL',
        businessEmail: null,
        businessPhone: null,
        address: 'Akwa',
        city: 'Douala',
        tier: 'TIER_2',
        registrationNumber: 'RC/DLA/2026/B/123',
        registrationDocumentUrl: 'kyb/b1/rccm.pdf',
        taxId: 'v1:iv:tag:secret-tax-id',
        verificationStatus: 'PENDING',
        operationalStatus: 'ACTIVE',
        verifiedAt: null,
        verifiedByAdminId: null,
        createdAt: new Date(),
      });

      const plainProfile = instanceToPlain(profileEntity);
      const plainBusiness = instanceToPlain(businessEntity);

      expect(plainProfile).not.toHaveProperty('idDocumentNumber');
      expect(plainBusiness).not.toHaveProperty('taxId');
    });
  });

  describe('backfill script (dry-run & idempotency)', () => {
    const makeMockDb = () => {
      const profiles = [
        { id: 'p-plain', idDocumentNumber: 'ID-PLAIN-001' },
        { id: 'p-already', idDocumentNumber: 'v1:existing:tag:data' },
      ];
      const businesses = [
        { id: 'b-plain', taxId: 'TAX-PLAIN-001' },
        { id: 'b-already', taxId: 'v1:existing:tag:data' },
      ];

      const db = {
        kycProfile: {
          findMany: jest.fn(() =>
            Promise.resolve(profiles.map((p) => ({ ...p }))),
          ),
          update: jest.fn(
            ({
              where,
              data,
            }: {
              where: { id: string };
              data: { idDocumentNumber: string };
            }) => {
              const target = profiles.find((p) => p.id === where.id);
              if (target) target.idDocumentNumber = data.idDocumentNumber;
              return Promise.resolve(target);
            },
          ),
        },
        business: {
          findMany: jest.fn(() =>
            Promise.resolve(businesses.map((b) => ({ ...b }))),
          ),
          update: jest.fn(
            ({
              where,
              data,
            }: {
              where: { id: string };
              data: { taxId: string };
            }) => {
              const target = businesses.find((b) => b.id === where.id);
              if (target) target.taxId = data.taxId;
              return Promise.resolve(target);
            },
          ),
        },
      };

      return { db, profiles, businesses };
    };

    it('dry-run mode reports counts without modifying rows in the database', async () => {
      const encryption = makeService();
      const { db, profiles, businesses } = makeMockDb();

      const stats = await backfillKycEncryption(
        db as unknown as Parameters<typeof backfillKycEncryption>[0],
        encryption,
        { dryRun: true },
      );

      expect(stats).toEqual({
        dryRun: true,
        profilesScanned: 2,
        profilesEncrypted: 1,
        profilesSkipped: 1,
        businessesScanned: 2,
        businessesEncrypted: 1,
        businessesSkipped: 1,
      });
      expect(db.kycProfile.update).not.toHaveBeenCalled();
      expect(db.business.update).not.toHaveBeenCalled();
      expect(profiles[0].idDocumentNumber).toBe('ID-PLAIN-001');
      expect(businesses[0].taxId).toBe('TAX-PLAIN-001');
    });

    it('is idempotent: applying twice encrypts plaintext rows once and skips all "v1:" rows on the second run', async () => {
      const encryption = makeService();
      const { db, profiles, businesses } = makeMockDb();

      const firstRun = await backfillKycEncryption(
        db as unknown as Parameters<typeof backfillKycEncryption>[0],
        encryption,
        { dryRun: false },
      );
      expect(firstRun.profilesEncrypted).toBe(1);
      expect(firstRun.businessesEncrypted).toBe(1);
      expect(profiles[0].idDocumentNumber).toMatch(/^v1:/);
      expect(businesses[0].taxId).toMatch(/^v1:/);
      expect(encryption.decrypt(profiles[0].idDocumentNumber)).toBe(
        'ID-PLAIN-001',
      );
      expect(encryption.decrypt(businesses[0].taxId)).toBe('TAX-PLAIN-001');

      const ciphertextProfileAfterFirst = profiles[0].idDocumentNumber;
      const ciphertextBusinessAfterFirst = businesses[0].taxId;

      db.kycProfile.update.mockClear();
      db.business.update.mockClear();

      const secondRun = await backfillKycEncryption(
        db as unknown as Parameters<typeof backfillKycEncryption>[0],
        encryption,
        { dryRun: false },
      );
      expect(secondRun).toEqual({
        dryRun: false,
        profilesScanned: 2,
        profilesEncrypted: 0,
        profilesSkipped: 2,
        businessesScanned: 2,
        businessesEncrypted: 0,
        businessesSkipped: 2,
      });
      expect(db.kycProfile.update).not.toHaveBeenCalled();
      expect(db.business.update).not.toHaveBeenCalled();
      expect(profiles[0].idDocumentNumber).toBe(ciphertextProfileAfterFirst);
      expect(businesses[0].taxId).toBe(ciphertextBusinessAfterFirst);
    });
  });
});

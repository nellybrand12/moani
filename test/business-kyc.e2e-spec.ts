import {
  ClassSerializerInterceptor,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import {
  BusinessType,
  IdDocumentType,
  KycStatus,
  Role,
} from '../generated/prisma/client';
import { AuthModule } from '../src/auth/auth.module';
import { OtpService } from '../src/auth/otp.service';
import { AuditLogModule } from '../src/lib/audit-log/audit-log.module';
import { CryptoModule } from '../src/lib/crypto/crypto.module';
import { PrismaModule } from '../src/lib/database/prisma/prisma.module';
import { PrismaService } from '../src/lib/database/prisma/prisma.service';
import { MailModule } from '../src/lib/mail/mail.module';
import { TokenBlacklistModule } from '../src/lib/token-blacklist/token-blacklist.module';
import { BusinessModule } from '../src/module/business/business.module';
import { NotificationsModule } from '../src/notifications/notifications.module';
import { REDIS_CLIENT } from '../src/redis/redis.constants';
import { RedisModule } from '../src/redis/redis.module';
import { UsersModule } from '../src/users/users.module';

interface UserRecord {
  id: string;
  role: Role;
}

interface KycProfileRecord {
  id: string;
  userId: string;
  idDocumentType: IdDocumentType | null;
  idDocumentNumber: string | null;
  idDocumentUrl: string | null;
  kycStatus: KycStatus;
  kycSubmittedAt: Date | null;
  kycVerifiedAt: Date | null;
  verifiedByAdminId: string | null;
}

interface BusinessRecord {
  id: string;
  ownerId: string;
  businessName: string;
  businessType: BusinessType;
  businessEmail: string | null;
  businessPhone: string | null;
  address: string;
  city: string;
  tier: string;
  registrationNumber: string | null;
  registrationDocumentUrl: string | null;
  taxId: string | null;
  verificationStatus: string;
  operationalStatus: string;
  verifiedAt: Date | null;
  verifiedByAdminId: string | null;
  createdAt: Date;
}

describe('Business & KYC routes (e2e)', () => {
  let app: INestApplication<App>;
  let jwt: JwtService;
  const users = new Map<string, UserRecord>([
    ['user-no-kyc', { id: 'user-no-kyc', role: Role.USER }],
    ['user-pending', { id: 'user-pending', role: Role.USER }],
    ['user-rejected', { id: 'user-rejected', role: Role.USER }],
    ['user-verified', { id: 'user-verified', role: Role.USER }],
    ['admin-user', { id: 'admin-user', role: Role.ADMIN }],
  ]);

  let kycProfiles: KycProfileRecord[] = [];
  let businesses: BusinessRecord[] = [];

  const resetDbState = () => {
    kycProfiles = [
      {
        id: 'kyc-pending',
        userId: 'user-pending',
        idDocumentType: IdDocumentType.NATIONAL_ID,
        idDocumentNumber: 'v1:iv:tag:secret-pending',
        idDocumentUrl: 'kyc/user-pending/id.jpg',
        kycStatus: KycStatus.PENDING,
        kycSubmittedAt: new Date(),
        kycVerifiedAt: null,
        verifiedByAdminId: null,
      },
      {
        id: 'kyc-rejected',
        userId: 'user-rejected',
        idDocumentType: IdDocumentType.NATIONAL_ID,
        idDocumentNumber: 'v1:iv:tag:secret-rejected',
        idDocumentUrl: 'kyc/user-rejected/id.jpg',
        kycStatus: KycStatus.REJECTED,
        kycSubmittedAt: new Date(),
        kycVerifiedAt: null,
        verifiedByAdminId: null,
      },
      {
        id: 'kyc-verified',
        userId: 'user-verified',
        idDocumentType: IdDocumentType.PASSPORT,
        idDocumentNumber: 'v1:iv:tag:secret-verified',
        idDocumentUrl: 'kyc/user-verified/id.jpg',
        kycStatus: KycStatus.VERIFIED,
        kycSubmittedAt: new Date(),
        kycVerifiedAt: new Date(),
        verifiedByAdminId: 'admin-user',
      },
      {
        id: 'kyc-admin-verified',
        userId: 'admin-user',
        idDocumentType: IdDocumentType.NATIONAL_ID,
        idDocumentNumber: 'v1:iv:tag:secret-admin-verified',
        idDocumentUrl: 'kyc/admin-user/id.jpg',
        kycStatus: KycStatus.VERIFIED,
        kycSubmittedAt: new Date(),
        kycVerifiedAt: new Date(),
        verifiedByAdminId: 'admin-user',
      },
    ];

    businesses = [
      {
        id: 'biz-existing-user',
        ownerId: 'user-verified',
        businessName: 'Existing User Shop',
        businessType: BusinessType.RETAIL,
        businessEmail: null,
        businessPhone: null,
        address: 'Akwa',
        city: 'Douala',
        tier: 'TIER_1',
        registrationNumber: null,
        registrationDocumentUrl: null,
        taxId: 'v1:iv:tag:secret-tax-1',
        verificationStatus: 'PENDING',
        operationalStatus: 'ACTIVE',
        verifiedAt: null,
        verifiedByAdminId: null,
        createdAt: new Date('2026-01-01T00:00:00Z'),
      },
      {
        id: 'biz-other-owner',
        ownerId: 'admin-user',
        businessName: 'Other Owner Salon',
        businessType: BusinessType.SALON_BARBERSHOP,
        businessEmail: null,
        businessPhone: null,
        address: 'Bastos',
        city: 'Yaounde',
        tier: 'TIER_1',
        registrationNumber: null,
        registrationDocumentUrl: null,
        taxId: 'v1:iv:tag:secret-tax-2',
        verificationStatus: 'VERIFIED',
        operationalStatus: 'ACTIVE',
        verifiedAt: new Date(),
        verifiedByAdminId: 'admin-user',
        createdAt: new Date('2026-01-02T00:00:00Z'),
      },
    ];
  };

  const mockPrisma = {
    db: {
      user: {
        findUnique: jest.fn(({ where }: { where: { id: string } }) =>
          Promise.resolve(users.get(where.id) ?? null),
        ),
      },
      kycProfile: {
        findUnique: jest.fn(({ where }: { where: { userId: string } }) =>
          Promise.resolve(
            kycProfiles.find((p) => p.userId === where.userId) ?? null,
          ),
        ),
        upsert: jest.fn(
          ({
            where,
            create,
          }: {
            where: { userId: string };
            create: { userId: string };
          }) => {
            const existing = kycProfiles.find((p) => p.userId === where.userId);
            if (existing) return Promise.resolve(existing);
            const created: KycProfileRecord = {
              id: `kyc-${kycProfiles.length + 1}`,
              userId: create.userId,
              idDocumentType: null,
              idDocumentNumber: null,
              idDocumentUrl: null,
              kycStatus: KycStatus.PENDING,
              kycSubmittedAt: null,
              kycVerifiedAt: null,
              verifiedByAdminId: null,
            };
            kycProfiles.push(created);
            return Promise.resolve(created);
          },
        ),
      },
      business: {
        findMany: jest.fn(({ where }: { where: { ownerId: string } }) =>
          Promise.resolve(
            businesses
              .filter((b) => b.ownerId === where.ownerId)
              .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
          ),
        ),
        create: jest.fn(
          ({
            data,
          }: {
            data: {
              ownerId: string;
              businessName: string;
              businessType: BusinessType;
              businessEmail: string | null;
              businessPhone: string | null;
              address: string;
              city: string;
              taxId: string | null;
            };
          }) => {
            const created: BusinessRecord = {
              id: `biz-${businesses.length + 1}`,
              ownerId: data.ownerId,
              businessName: data.businessName,
              businessType: data.businessType,
              businessEmail: data.businessEmail,
              businessPhone: data.businessPhone,
              address: data.address,
              city: data.city,
              tier: 'TIER_1',
              registrationNumber: null,
              registrationDocumentUrl: null,
              taxId: data.taxId,
              verificationStatus: 'PENDING',
              operationalStatus: 'ACTIVE',
              verifiedAt: null,
              verifiedByAdminId: null,
              createdAt: new Date(),
            };
            businesses.push(created);
            return Promise.resolve(created);
          },
        ),
      },
    },
    onModuleInit: jest.fn(),
    onModuleDestroy: jest.fn(),
  };

  const tokenFor = (sub: string) => jwt.sign({ sub });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [
            () => ({
              JWT_SECRET: 'e2e-test-secret',
              JWT_EXPIRES_IN: '1h',
              ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
            }),
          ],
        }),
        ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }]),
        PassportModule,
        JwtModule.register({ secret: 'e2e-test-secret' }),
        RedisModule,
        TokenBlacklistModule,
        AuditLogModule,
        CryptoModule,
        PrismaModule,
        MailModule,
        NotificationsModule,
        AuthModule,
        UsersModule,
        BusinessModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue(mockPrisma)
      .overrideProvider(OtpService)
      .useValue({ send: jest.fn(), verify: jest.fn() })
      .overrideProvider(REDIS_CLIENT)
      .useValue({
        get: jest.fn().mockResolvedValue(null),
        set: jest.fn().mockResolvedValue('OK'),
        del: jest.fn().mockResolvedValue(1),
        ttl: jest.fn().mockResolvedValue(-2),
      })
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalInterceptors(
      new ClassSerializerInterceptor(app.get(Reflector)),
    );

    await app.init();
    jwt = moduleRef.get(JwtService);
  });

  beforeEach(() => {
    resetDbState();
  });

  afterAll(async () => {
    await app.close();
  });

  describe('GET /kyc/profile', () => {
    it('returns 401 without a token', async () => {
      await request(app.getHttpServer()).get('/kyc/profile').expect(401);
    });

    it('lazily creates and returns KycProfile for a USER without prior profile, excluding idDocumentNumber', async () => {
      const res = await request(app.getHttpServer())
        .get('/kyc/profile')
        .set('Authorization', `Bearer ${tokenFor('user-no-kyc')}`)
        .expect(200);

      const body = res.body as Record<string, unknown>;
      expect(body.userId).toBe('user-no-kyc');
      expect(body.kycStatus).toBe('PENDING');
      expect(body).not.toHaveProperty('idDocumentNumber');
    });

    it('returns existing KycProfile for USER and ADMIN, excluding idDocumentNumber', async () => {
      const userRes = await request(app.getHttpServer())
        .get('/kyc/profile')
        .set('Authorization', `Bearer ${tokenFor('user-verified')}`)
        .expect(200);
      expect((userRes.body as Record<string, unknown>).kycStatus).toBe(
        'VERIFIED',
      );
      expect(userRes.body).not.toHaveProperty('idDocumentNumber');

      await request(app.getHttpServer())
        .get('/kyc/profile')
        .set('Authorization', `Bearer ${tokenFor('admin-user')}`)
        .expect(200);
    });
  });

  describe('GET /businesses', () => {
    it('returns 401 without a token', async () => {
      await request(app.getHttpServer()).get('/businesses').expect(401);
    });

    it('allows any authenticated USER to list only their own businesses with taxId excluded', async () => {
      const res = await request(app.getHttpServer())
        .get('/businesses')
        .set('Authorization', `Bearer ${tokenFor('user-verified')}`)
        .expect(200);

      const list = res.body as Array<Record<string, unknown>>;
      expect(list).toHaveLength(1);
      expect(list[0].id).toBe('biz-existing-user');
      expect(list[0]).not.toHaveProperty('taxId');
    });

    it('returns empty array for an authenticated USER with no businesses and no KYC profile', async () => {
      const res = await request(app.getHttpServer())
        .get('/businesses')
        .set('Authorization', `Bearer ${tokenFor('user-no-kyc')}`)
        .expect(200);

      expect(res.body).toEqual([]);
    });
  });

  describe('POST /businesses', () => {
    const payload = {
      businessName: 'Chez Paul',
      businessType: 'RESTAURANT_FOOD',
      address: 'Bonapriso',
      city: 'Douala',
    };

    it('returns 401 without a token', async () => {
      await request(app.getHttpServer())
        .post('/businesses')
        .send(payload)
        .expect(401);
    });

    it.each([['user-no-kyc'], ['user-pending'], ['user-rejected']])(
      'returns 403 when kycStatus is not VERIFIED (%s)',
      async (userId) => {
        await request(app.getHttpServer())
          .post('/businesses')
          .set('Authorization', `Bearer ${tokenFor(userId)}`)
          .send(payload)
          .expect(403);
      },
    );

    it('returns 201 for a USER with kycStatus=VERIFIED and excludes taxId', async () => {
      const res = await request(app.getHttpServer())
        .post('/businesses')
        .set('Authorization', `Bearer ${tokenFor('user-verified')}`)
        .send(payload)
        .expect(201);

      const body = res.body as Record<string, unknown>;
      expect(body.ownerId).toBe('user-verified');
      expect(body.businessName).toBe('Chez Paul');
      expect(body.tier).toBe('TIER_1');
      expect(body).not.toHaveProperty('taxId');
    });

    it('returns 201 for an ADMIN with kycStatus=VERIFIED', async () => {
      const res = await request(app.getHttpServer())
        .post('/businesses')
        .set('Authorization', `Bearer ${tokenFor('admin-user')}`)
        .send(payload)
        .expect(201);

      expect((res.body as Record<string, unknown>).ownerId).toBe('admin-user');
    });
  });

  describe('Removed legacy routes', () => {
    it('returns 404 for removed /auth/merchant/register and legacy /merchants/* routes', async () => {
      const token = tokenFor('user-verified');
      await request(app.getHttpServer())
        .post('/auth/merchant/register')
        .send({})
        .expect(404);
      await request(app.getHttpServer())
        .get('/merchants/businesses')
        .set('Authorization', `Bearer ${token}`)
        .expect(404);
      await request(app.getHttpServer())
        .post('/merchants/businesses')
        .set('Authorization', `Bearer ${token}`)
        .send({})
        .expect(404);
      await request(app.getHttpServer())
        .get('/merchants/profile')
        .set('Authorization', `Bearer ${token}`)
        .expect(404);
    });
  });
});

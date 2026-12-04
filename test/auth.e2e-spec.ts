import {
  ClassSerializerInterceptor,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Reflector } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import * as bcrypt from 'bcrypt';
import { Role } from '../generated/prisma/client';
import { AuthModule } from '../src/auth/auth.module';
import { OtpService } from '../src/auth/otp.service';
import { AuditLogModule } from '../src/lib/audit-log/audit-log.module';
import { PrismaModule } from '../src/lib/database/prisma/prisma.module';
import { PrismaService } from '../src/lib/database/prisma/prisma.service';
import { MailModule } from '../src/lib/mail/mail.module';
import { NotificationsModule } from '../src/notifications/notifications.module';
import { REDIS_CLIENT } from '../src/redis/redis.constants';
import { RedisModule } from '../src/redis/redis.module';
import { TokenBlacklistModule } from '../src/lib/token-blacklist/token-blacklist.module';
import { UsersModule } from '../src/users/users.module';

// ── Fixtures ─────────────────────────────────────────────────────────────────

const TEST_PHONE = '+237670000099';
const TEST_PASSWORD = 'Secure1pass';
const TEST_OTP = '123456';
const USER_ID = '00000000-0000-0000-0000-000000000001';

const hashedPassword = bcrypt.hashSync(TEST_PASSWORD, 1);

const storedUser = {
  id: USER_ID,
  phone: TEST_PHONE,
  isPhoneVerified: true,
  isEmailVerified: true,
  email: null as string | null,
  firstName: 'E2E',
  lastName: 'User',
  profilePicture: null,
  passwordHash: hashedPassword,
  dateOfBirth: new Date('1995-06-15'),
  transactionPinHash: bcrypt.hashSync('1234', 1),
  role: Role.USER,
  createdAt: new Date(),
  updatedAt: new Date(),
};

// ── Mocks ─────────────────────────────────────────────────────────────────────

const mockPrisma = {
  db: {
    user: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    phoneOtp: {
      create: jest.fn().mockResolvedValue(undefined),
      findFirst: jest.fn(),
      update: jest.fn().mockResolvedValue(undefined),
    },
  },
  onModuleInit: jest.fn(),
  onModuleDestroy: jest.fn(),
};

const mockOtp = {
  send: jest.fn().mockResolvedValue(undefined),
  verify: jest.fn().mockResolvedValue(undefined),
};

// ── Suite ─────────────────────────────────────────────────────────────────────

describe('Auth (e2e)', () => {
  let app: INestApplication<App>;
  let jwtService: JwtService;
  let accessToken: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [
            () => ({
              JWT_SECRET: 'e2e-test-secret',
              JWT_EXPIRES_IN: '1h',
              OTP_TTL_MINUTES: '10',
              ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
            }),
          ],
        }),
        ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }]),
        PassportModule,
        JwtModule.register({
          secret: 'e2e-test-secret',
          signOptions: { expiresIn: '1h' },
        }),
        RedisModule,
        TokenBlacklistModule,
        AuditLogModule,
        PrismaModule,
        MailModule,
        NotificationsModule,
        AuthModule,
        UsersModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue(mockPrisma)
      .overrideProvider(OtpService)
      .useValue(mockOtp)
      .overrideProvider(REDIS_CLIENT)
      .useValue({
        get: jest.fn().mockResolvedValue(null),
        set: jest.fn().mockResolvedValue('OK'),
        del: jest.fn().mockResolvedValue(1),
        ttl: jest.fn().mockResolvedValue(-2),
        incr: jest.fn().mockResolvedValue(1),
        expire: jest.fn().mockResolvedValue(1),
      })
      .compile();

    app = moduleFixture.createNestApplication();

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
    jwtService = moduleFixture.get(JwtService);
  });

  afterAll(async () => {
    await app.close();
  });

  // ── register ───────────────────────────────────────────────────────────────

  describe('POST /auth/register', () => {
    beforeEach(() => {
      mockPrisma.db.user.findUnique.mockResolvedValue(null);
      mockPrisma.db.user.create.mockResolvedValue(storedUser);
      mockOtp.verify.mockResolvedValue(undefined);
    });

    it('returns accessToken and excludes passwordHash + transactionPinHash', async () => {
      const res = await request(app.getHttpServer())
        .post('/auth/register')
        .send({
          phone: TEST_PHONE,
          otp: TEST_OTP,
          firstName: 'E2E',
          lastName: 'User',
          password: TEST_PASSWORD,
          dateOfBirth: '1995-06-15',
          transactionPin: '1234',
        })
        .expect(201);

      interface RegisterBody {
        accessToken: string;
        user: {
          id: string;
          passwordHash?: string;
          transactionPinHash?: string;
        };
      }

      const body = res.body as RegisterBody;

      expect(body).toHaveProperty('accessToken');
      expect(typeof body.accessToken).toBe('string');
      expect(body.user).toBeDefined();
      expect(body.user.passwordHash).toBeUndefined();
      expect(body.user.transactionPinHash).toBeUndefined();

      accessToken = body.accessToken;
    });
  });

  // ── GET /users/:id — self access ───────────────────────────────────────────

  describe('GET /users/:id (self)', () => {
    it('returns 200 for the authenticated user accessing their own resource', async () => {
      mockPrisma.db.user.findUnique.mockResolvedValue(storedUser);

      const res = await request(app.getHttpServer())
        .get(`/users/${USER_ID}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      interface UserBody {
        id: string;
        passwordHash?: string;
        transactionPinHash?: string;
      }
      const body = res.body as UserBody;

      expect(body.id).toBe(USER_ID);
      expect(body.passwordHash).toBeUndefined();
      expect(body.transactionPinHash).toBeUndefined();
    });
  });

  // ── GET /users/:id — cross-user access denied ──────────────────────────────

  describe('GET /users/:id (different user)', () => {
    it("returns 403 when a user tries to access another user's resource", async () => {
      mockPrisma.db.user.findUnique.mockResolvedValue(storedUser);

      const OTHER_ID = '00000000-0000-0000-0000-000000000002';

      await request(app.getHttpServer())
        .get(`/users/${OTHER_ID}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(403);
    });
  });

  // ── GET /auth/me with legacy role claim ────────────────────────────────────

  describe('GET /auth/me (legacy token role re-read)', () => {
    it('authenticates an old token carrying role MERCHANT as USER when DB row is USER', async () => {
      mockPrisma.db.user.findUnique.mockResolvedValue(storedUser);
      const legacyToken = jwtService.sign({
        sub: USER_ID,
        role: 'MERCHANT',
      });

      const res = await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${legacyToken}`)
        .expect(200);

      const body = res.body as { id: string; role: string };
      expect(body.id).toBe(USER_ID);
      expect(body.role).toBe('USER');
    });
  });

  // ── Email normalization across register, login, and PATCH /users/:id ───────

  describe('Email case normalization (e2e)', () => {
    it('registers with a mixed-case email, logs in with any casing, and normalizes PATCH /users/:id', async () => {
      const statefulUser = {
        ...storedUser,
        id: '00000000-0000-0000-0000-000000000099',
        phone: '+237670000199',
        email: null as string | null,
        isEmailVerified: true,
      };

      mockPrisma.db.user.findUnique.mockImplementation(
        ({
          where,
        }: {
          where: { id?: string; phone?: string; email?: string };
        }) => {
          if (where.id === statefulUser.id) {
            return Promise.resolve({ ...statefulUser });
          }
          if (where.phone === statefulUser.phone) {
            return Promise.resolve(
              statefulUser.email !== null ? { ...statefulUser } : null,
            );
          }
          if (where.email !== undefined) {
            return Promise.resolve(
              where.email === statefulUser.email ? { ...statefulUser } : null,
            );
          }
          return Promise.resolve(null);
        },
      );

      mockPrisma.db.user.create.mockImplementation(
        ({ data }: { data: { email?: string | null } }) => {
          statefulUser.email = data.email ?? null;
          return Promise.resolve({ ...statefulUser });
        },
      );

      mockPrisma.db.user.update.mockImplementation(
        ({
          data,
        }: {
          data: { email?: string | null; isEmailVerified?: boolean };
        }) => {
          if (data.email !== undefined) statefulUser.email = data.email;
          if (data.isEmailVerified !== undefined) {
            statefulUser.isEmailVerified = data.isEmailVerified;
          }
          return Promise.resolve({ ...statefulUser });
        },
      );

      const regRes = await request(app.getHttpServer())
        .post('/auth/register')
        .send({
          phone: statefulUser.phone,
          otp: TEST_OTP,
          email: '  Mixed.Case@Example.COM  ',
          firstName: 'Mixed',
          lastName: 'Case',
          password: TEST_PASSWORD,
          dateOfBirth: '1995-06-15',
          transactionPin: '1234',
        })
        .expect(201);

      const regBody = regRes.body as {
        accessToken: string;
        user: { email: string };
      };
      expect(regBody.user.email).toBe('mixed.case@example.com');
      expect(statefulUser.email).toBe('mixed.case@example.com');

      for (const loginEmail of [
        'mixed.case@example.com',
        'MIXED.CASE@EXAMPLE.COM',
        '  MiXeD.cAsE@eXaMpLe.CoM ',
      ]) {
        const loginRes = await request(app.getHttpServer())
          .post('/auth/login')
          .send({ email: loginEmail, password: TEST_PASSWORD })
          .expect(200);
        expect(
          (loginRes.body as { accessToken?: string }).accessToken,
        ).toBeTruthy();
      }

      const patchRes = await request(app.getHttpServer())
        .patch(`/users/${statefulUser.id}`)
        .set('Authorization', `Bearer ${regBody.accessToken}`)
        .send({ email: '  Patched.Email@Example.COM  ' })
        .expect(200);

      const patchBody = patchRes.body as {
        email: string;
        isEmailVerified: boolean;
      };
      expect(patchBody.email).toBe('patched.email@example.com');
      expect(patchBody.isEmailVerified).toBe(false);
      expect(statefulUser.email).toBe('patched.email@example.com');
    });
  });
});

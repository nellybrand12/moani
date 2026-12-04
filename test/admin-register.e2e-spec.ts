import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { AuthModule } from '../src/auth/auth.module';
import { OtpService } from '../src/auth/otp.service';
import { AuditLogModule } from '../src/lib/audit-log/audit-log.module';
import { PrismaModule } from '../src/lib/database/prisma/prisma.module';
import { PrismaService } from '../src/lib/database/prisma/prisma.service';
import { MailModule } from '../src/lib/mail/mail.module';
import { TokenBlacklistModule } from '../src/lib/token-blacklist/token-blacklist.module';
import { NotificationsModule } from '../src/notifications/notifications.module';
import { REDIS_CLIENT } from '../src/redis/redis.constants';
import { RedisModule } from '../src/redis/redis.module';
import { UsersModule } from '../src/users/users.module';

const NEW_ID = '00000000-0000-0000-0000-0000000000bb';
const roles: Record<string, string> = {
  'admin-id': 'ADMIN',
  'user-id': 'USER',
};

interface CreatedUserArg {
  data: {
    role: string;
    adminProfile: { create: { permissionsLevel: number } };
    [key: string]: unknown;
  };
}

const tx = {
  user: {
    create: jest.fn().mockImplementation(({ data }: CreatedUserArg) =>
      Promise.resolve({
        id: NEW_ID,
        ...data,
        adminProfile: undefined,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    ),
  },
  auditLog: { create: jest.fn().mockResolvedValue({}) },
};

const mockPrisma = {
  db: {
    user: {
      findUnique: jest.fn(({ where }: { where: { id?: string } }) =>
        where.id
          ? Promise.resolve(
              roles[where.id] ? { id: where.id, role: roles[where.id] } : null,
            )
          : Promise.resolve(null),
      ),
    },
    $transaction: jest.fn((cb: (client: typeof tx) => unknown) => cb(tx)),
  },
  onModuleInit: jest.fn(),
  onModuleDestroy: jest.fn(),
};

const body = {
  phone: '+237670000123',
  email: 'new.admin@example.com',
  password: 'Secure1pass',
  firstName: 'New',
  lastName: 'Admin',
  permissionsLevel: 5,
};

describe('POST /auth/admin/register (e2e)', () => {
  let app: INestApplication<App>;
  let jwt: JwtService;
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
        PrismaModule,
        AuditLogModule,
        MailModule,
        NotificationsModule,
        AuthModule,
        UsersModule,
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
    await app.init();
    jwt = moduleRef.get(JwtService);
  });

  afterAll(() => app.close());
  beforeEach(() => {
    tx.user.create.mockClear();
    tx.auditLog.create.mockClear();
  });

  it('401 without a token', async () => {
    await request(app.getHttpServer())
      .post('/auth/admin/register')
      .send(body)
      .expect(401);
    expect(tx.user.create).not.toHaveBeenCalled();
  });

  it('403 for USER', async () => {
    await request(app.getHttpServer())
      .post('/auth/admin/register')
      .set('Authorization', `Bearer ${tokenFor('user-id')}`)
      .send(body)
      .expect(403);
    expect(tx.user.create).not.toHaveBeenCalled();
  });

  it('201 for ADMIN and writes an audit log', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/admin/register')
      .set('Authorization', `Bearer ${tokenFor('admin-id')}`)
      .send(body)
      .expect(201);

    expect((res.body as { accessToken?: string }).accessToken).toBeUndefined();
    const calls = tx.user.create.mock.calls as Array<[CreatedUserArg]>;
    expect(calls[0][0].data.role).toBe('ADMIN');
    expect(calls[0][0].data.adminProfile.create.permissionsLevel).toBe(5);
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: 'admin-id',
        action: 'ADMIN_CREATED',
        targetType: 'User',
        targetId: NEW_ID,
        metadata: { permissionsLevel: 5 },
      }) as unknown,
    });
  });
});

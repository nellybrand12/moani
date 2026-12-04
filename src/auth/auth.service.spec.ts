import {
  ConflictException,
  HttpStatus,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { Role } from '../../generated/prisma/client';
import { AuditLogService } from '../lib/audit-log/audit-log.service';
import { PrismaService } from '../lib/database/prisma/prisma.service';
import { TokenBlacklistService } from '../lib/token-blacklist/token-blacklist.service';
import { REDIS_CLIENT } from '../redis/redis.constants';
import { UserEntity } from '../users/entities/user.entity';
import { AuthService } from './auth.service';
import { LoginLockoutException } from './otp-rate-limit.util';
import { OtpService } from './otp.service';

// ── Helpers ──────────────────────────────────────────────────────────────────

const mockUser = {
  id: 'uuid-1',
  phone: '+237600000001',
  isPhoneVerified: true,
  isEmailVerified: true,
  email: 'jane@example.com',
  firstName: 'Jane',
  lastName: 'Doe',
  profilePicture: null,
  passwordHash: '$2b$10$hashed',
  dateOfBirth: new Date('1995-01-01'),
  transactionPinHash: '$2b$10$pinHashed',
  role: Role.USER,
  createdAt: new Date(),
  updatedAt: new Date(),
};

const makePrisma = () => ({
  db: {
    user: {
      findUnique: jest.fn(),
      create: jest.fn(),
    },
  },
});

const makeOtp = () => ({
  send: jest.fn().mockResolvedValue(undefined),
  verify: jest.fn().mockResolvedValue(undefined),
});

const makeJwt = () => ({
  sign: jest.fn().mockReturnValue('signed.jwt.token'),
  decode: jest
    .fn()
    .mockReturnValue({ exp: Math.floor(Date.now() / 1000) + 3600 }),
});

const makeBlacklist = () => ({
  revoke: jest.fn().mockResolvedValue(undefined),
  isRevoked: jest.fn().mockResolvedValue(false),
});

const makeRedis = () => {
  const store = new Map<string, { value: string; ttl: number }>();

  return {
    store,
    get: jest.fn<Promise<string | null>, [string]>((key: string) =>
      Promise.resolve(store.get(key)?.value ?? null),
    ),
    del: jest.fn<Promise<number>, [string]>((key: string) => {
      const existed = store.delete(key);
      return Promise.resolve(existed ? 1 : 0);
    }),
    incr: jest.fn<Promise<number>, [string]>((key: string) => {
      const entry = store.get(key);
      const next = (entry ? Number(entry.value) : 0) + 1;
      store.set(key, { value: String(next), ttl: entry?.ttl ?? -1 });
      return Promise.resolve(next);
    }),
    expire: jest.fn<Promise<number>, [string, number]>(
      (key: string, seconds: number) => {
        const entry = store.get(key);
        if (!entry) return Promise.resolve(0);
        entry.ttl = seconds;
        return Promise.resolve(1);
      },
    ),
    ttl: jest.fn<Promise<number>, [string]>((key: string) =>
      Promise.resolve(store.get(key)?.ttl ?? 900),
    ),
  };
};

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('AuthService', () => {
  let service: AuthService;
  let prisma: ReturnType<typeof makePrisma>;
  let otp: ReturnType<typeof makeOtp>;
  let jwt: ReturnType<typeof makeJwt>;
  let blacklist: ReturnType<typeof makeBlacklist>;
  let redis: ReturnType<typeof makeRedis>;
  let auditLog: { log: jest.Mock };

  beforeEach(async () => {
    prisma = makePrisma();
    otp = makeOtp();
    jwt = makeJwt();
    blacklist = makeBlacklist();
    redis = makeRedis();
    auditLog = { log: jest.fn().mockResolvedValue({}) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: PrismaService, useValue: prisma },
        { provide: OtpService, useValue: otp },
        { provide: JwtService, useValue: jwt },
        { provide: TokenBlacklistService, useValue: blacklist },
        { provide: AuditLogService, useValue: auditLog },
        { provide: REDIS_CLIENT, useValue: redis },
      ],
    }).compile();

    service = module.get(AuthService);
  });

  // ── sendOtp ────────────────────────────────────────────────────────────────

  describe('sendOtp', () => {
    it('sends OTP with default channel when no channel provided', async () => {
      prisma.db.user.findUnique.mockResolvedValue(null);

      const result = await service.sendOtp({ phone: '+237600000001' });

      expect(result).toEqual({ message: 'OTP sent successfully' });
      expect(otp.send).toHaveBeenCalledWith('+237600000001', 'sms');
    });

    it('sends OTP via whatsapp channel when specified', async () => {
      prisma.db.user.findUnique.mockResolvedValue(null);

      const result = await service.sendOtp({
        phone: '+237600000001',
        channel: 'whatsapp',
      });

      expect(result).toEqual({ message: 'OTP sent successfully' });
      expect(otp.send).toHaveBeenCalledWith('+237600000001', 'whatsapp');
    });

    it('throws ConflictException when phone is already registered', async () => {
      prisma.db.user.findUnique.mockResolvedValue(mockUser);

      await expect(service.sendOtp({ phone: '+237600000001' })).rejects.toThrow(
        ConflictException,
      );
      expect(otp.send).not.toHaveBeenCalled();
    });
  });

  // ── register ───────────────────────────────────────────────────────────────

  describe('register', () => {
    const dto = {
      phone: '+237600000001',
      otp: '123456',
      firstName: 'Jane',
      lastName: 'Doe',
      email: undefined,
      password: 'Secure1pass',
      dateOfBirth: '1995-01-01',
      transactionPin: '1234',
    };

    it('returns { accessToken, user } on success', async () => {
      prisma.db.user.findUnique.mockResolvedValue(null);
      prisma.db.user.create.mockResolvedValue(mockUser);

      const result = await service.register(dto);

      expect(result.accessToken).toBe('signed.jwt.token');
      expect(result.user).toBeInstanceOf(UserEntity);
    });

    it('throws ConflictException when phone is already registered', async () => {
      prisma.db.user.findUnique.mockResolvedValue(mockUser);

      await expect(service.register(dto)).rejects.toThrow(ConflictException);
    });

    it('throws when OTP verification fails', async () => {
      prisma.db.user.findUnique.mockResolvedValue(null);
      otp.verify.mockRejectedValue(new UnauthorizedException('Invalid OTP'));

      await expect(service.register(dto)).rejects.toThrow(
        UnauthorizedException,
      );
      expect(prisma.db.user.create).not.toHaveBeenCalled();
    });

    it('hashes password and transactionPin before persisting', async () => {
      prisma.db.user.findUnique.mockResolvedValue(null);
      prisma.db.user.create.mockResolvedValue(mockUser);

      await service.register(dto);

      const calls = prisma.db.user.create.mock.calls as Array<
        [{ data: { passwordHash: string; transactionPinHash: string } }]
      >;
      const createCall = calls[0][0];
      expect(createCall.data.passwordHash).not.toBe(dto.password);
      expect(createCall.data.transactionPinHash).not.toBe(dto.transactionPin);
      expect(createCall.data.passwordHash).toMatch(/^\$2[ab]\$/);
      expect(createCall.data.transactionPinHash).toMatch(/^\$2[ab]\$/);
    });

    it('normalizes mixed-case and whitespace-padded email on register', async () => {
      prisma.db.user.findUnique.mockResolvedValue(null);
      prisma.db.user.create.mockImplementation(({ data }: { data: any }) =>
        Promise.resolve({ ...mockUser, ...(data as Record<string, unknown>) }),
      );

      const result = await service.register({
        ...dto,
        email: '  Jane.DOE@Example.COM  ',
      });

      const calls = prisma.db.user.create.mock.calls as Array<
        [{ data: { email: string | null } }]
      >;
      expect(calls[0][0].data.email).toBe('jane.doe@example.com');
      expect(result.user.email).toBe('jane.doe@example.com');
    });
  });

  // ── login & per-identifier lockout ─────────────────────────────────────────

  describe('login', () => {
    const password = 'Secure1pass';

    it('throws UnauthorizedException for unknown phone', async () => {
      prisma.db.user.findUnique.mockResolvedValue(null);

      await expect(
        service.login({ phone: '+237600000001', password }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('throws UnauthorizedException for wrong password with the same message', async () => {
      let unknownPhoneError: UnauthorizedException | undefined;
      let wrongPasswordError: UnauthorizedException | undefined;

      prisma.db.user.findUnique.mockResolvedValueOnce(null);
      try {
        await service.login({ phone: '+237600000001', password });
      } catch (e) {
        unknownPhoneError = e as UnauthorizedException;
      }

      prisma.db.user.findUnique.mockResolvedValueOnce({
        ...mockUser,
        passwordHash: '$2b$10$badHash',
      });
      try {
        await service.login({ phone: '+237600000002', password });
      } catch (e) {
        wrongPasswordError = e as UnauthorizedException;
      }

      expect(unknownPhoneError?.message).toBe(wrongPasswordError?.message);
    });

    it('returns { accessToken, user } on correct credentials', async () => {
      const bcrypt = await import('bcrypt');
      const hash = await bcrypt.hash(password, 1);

      prisma.db.user.findUnique.mockResolvedValue({
        ...mockUser,
        passwordHash: hash,
      });

      const result = await service.login({ phone: '+237600000001', password });

      expect(result.accessToken).toBe('signed.jwt.token');
      expect(result.user).toBeInstanceOf(UserEntity);
    });

    it('increments login-fail:<normalized id>, sets EXPIRE 900 on 1st failure, locks with 429 on 5th failure, and writes an AuditLog entry', async () => {
      prisma.db.user.findUnique.mockResolvedValue({
        ...mockUser,
        passwordHash: '$2b$10$badHash',
      });

      // Attempts 1..4 return 401 UnauthorizedException
      for (let i = 1; i <= 4; i++) {
        await expect(
          service.login({ email: '  Jane@Example.com ', password: 'wrong' }),
        ).rejects.toThrow(UnauthorizedException);
      }

      expect(redis.expire).toHaveBeenCalledTimes(1);
      expect(redis.expire).toHaveBeenCalledWith(
        'login-fail:jane@example.com',
        900,
      );
      expect(auditLog.log).not.toHaveBeenCalled();

      // 5th failure locks the identifier, writes an AuditLog entry, and throws 429
      let fifthError: unknown;
      try {
        await service.login({ email: 'JANE@example.com', password: 'wrong' });
      } catch (err) {
        fifthError = err;
      }

      expect(fifthError).toBeInstanceOf(LoginLockoutException);
      expect((fifthError as LoginLockoutException).getStatus()).toBe(
        HttpStatus.TOO_MANY_REQUESTS,
      );
      expect((fifthError as LoginLockoutException).retryAfter).toBe(900);

      expect(auditLog.log).toHaveBeenCalledTimes(1);
      expect(auditLog.log).toHaveBeenCalledWith(
        mockUser.id,
        'LOGIN_IDENTIFIER_LOCKED',
        'User',
        mockUser.id,
        expect.objectContaining({
          identifier: 'jane@example.com',
          failures: 5,
          lockoutSeconds: 900,
        }),
      );

      // Subsequent attempt while locked immediately throws 429 without hitting DB
      prisma.db.user.findUnique.mockClear();
      await expect(
        service.login({ email: 'jane@example.com', password }),
      ).rejects.toThrow(LoginLockoutException);
      expect(prisma.db.user.findUnique).not.toHaveBeenCalled();
    });

    it('resets login-fail:<id> counter on a successful login before 5 failures', async () => {
      const bcrypt = await import('bcrypt');
      const hash = await bcrypt.hash(password, 1);

      prisma.db.user.findUnique.mockResolvedValue({
        ...mockUser,
        passwordHash: hash,
      });

      // 3 failed attempts
      for (let i = 1; i <= 3; i++) {
        await expect(
          service.login({ phone: '+237600000001', password: 'wrong' }),
        ).rejects.toThrow(UnauthorizedException);
      }
      expect(redis.store.get('login-fail:+237600000001')?.value).toBe('3');

      // 4th attempt succeeds -> resets counter
      await expect(
        service.login({ phone: '+237600000001', password }),
      ).resolves.toHaveProperty('accessToken');
      expect(redis.del).toHaveBeenCalledWith('login-fail:+237600000001');
      expect(redis.store.has('login-fail:+237600000001')).toBe(false);

      // Next 4 failures still return 401 (counter started fresh from 0)
      for (let i = 1; i <= 4; i++) {
        await expect(
          service.login({ phone: '+237600000001', password: 'wrong' }),
        ).rejects.toThrow(UnauthorizedException);
      }
    });

    it('counts attempts for unknown identifiers identically and returns the identical 401/429 responses (anti-enumeration)', async () => {
      // Known user with wrong password
      prisma.db.user.findUnique.mockImplementation(
        ({ where }: { where: { phone?: string } }) =>
          Promise.resolve(
            where.phone === '+237600000001'
              ? { ...mockUser, passwordHash: '$2b$10$badHash' }
              : null,
          ),
      );

      for (let i = 1; i <= 4; i++) {
        let knownErr: UnauthorizedException | undefined;
        let unknownErr: UnauthorizedException | undefined;
        try {
          await service.login({ phone: '+237600000001', password: 'wrong' });
        } catch (e) {
          knownErr = e as UnauthorizedException;
        }
        try {
          await service.login({ phone: '+237699999999', password: 'wrong' });
        } catch (e) {
          unknownErr = e as UnauthorizedException;
        }
        expect(knownErr?.getStatus()).toBe(401);
        expect(unknownErr?.getStatus()).toBe(401);
        expect(knownErr?.getResponse()).toEqual(unknownErr?.getResponse());
      }

      // 5th attempt on both known and unknown identifier produces identical 429 response
      let knownLockErr: LoginLockoutException | undefined;
      let unknownLockErr: LoginLockoutException | undefined;
      try {
        await service.login({ phone: '+237600000001', password: 'wrong' });
      } catch (e) {
        knownLockErr = e as LoginLockoutException;
      }
      try {
        await service.login({ phone: '+237699999999', password: 'wrong' });
      } catch (e) {
        unknownLockErr = e as LoginLockoutException;
      }

      expect(knownLockErr).toBeInstanceOf(LoginLockoutException);
      expect(unknownLockErr).toBeInstanceOf(LoginLockoutException);
      expect(knownLockErr?.getResponse()).toEqual(
        unknownLockErr?.getResponse(),
      );
      expect(auditLog.log).toHaveBeenCalledTimes(2);
    });
  });
});

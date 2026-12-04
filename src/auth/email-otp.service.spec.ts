import {
  BadRequestException,
  ConflictException,
  HttpStatus,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { MailService } from '../lib/mail/mail.service';
import { REDIS_CLIENT } from '../redis/redis.constants';
import { EmailOtpService } from './email-otp.service';
import { OtpHourlyLimitException } from './otp-rate-limit.util';

// ── Helpers ──────────────────────────────────────────────────────────────────

const makeRedis = () => {
  const store = new Map<string, { value: string; ttl: number }>();

  return {
    store,
    get: jest.fn<Promise<string | null>, [string]>((key: string) =>
      Promise.resolve(store.get(key)?.value ?? null),
    ),
    set: jest.fn<Promise<'OK' | null>, unknown[]>(
      (...args: unknown[]): Promise<'OK' | null> => {
        const key = args[0] as string;
        const value = String(args[1]);
        const hasNx = args.includes('NX');
        const hasKeepTtl = args.includes('KEEPTTL');
        const exIdx = args.indexOf('EX');
        const exSeconds =
          exIdx !== -1 && typeof args[exIdx + 1] === 'number'
            ? (args[exIdx + 1] as number)
            : 600;

        if (hasNx && store.has(key)) {
          return Promise.resolve(null);
        }

        const existingTtl = store.get(key)?.ttl ?? 600;
        store.set(key, {
          value,
          ttl: hasKeepTtl ? existingTtl : exSeconds,
        });
        return Promise.resolve('OK');
      },
    ),
    del: jest.fn<Promise<number>, [string]>((key: string) => {
      const existed = store.delete(key);
      return Promise.resolve(existed ? 1 : 0);
    }),
    ttl: jest.fn<Promise<number>, [string]>((key: string) => {
      const entry = store.get(key);
      return Promise.resolve(entry ? entry.ttl : -2);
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
  };
};

const makeMail = () => ({
  send: jest.fn().mockResolvedValue(undefined),
});

const makeConfig = (otpTtl = '10') => ({
  get: jest.fn().mockReturnValue(otpTtl),
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('EmailOtpService', () => {
  let service: EmailOtpService;
  let redis: ReturnType<typeof makeRedis>;
  let mail: ReturnType<typeof makeMail>;

  beforeEach(async () => {
    redis = makeRedis();
    mail = makeMail();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EmailOtpService,
        { provide: REDIS_CLIENT, useValue: redis },
        { provide: MailService, useValue: mail },
        { provide: ConfigService, useValue: makeConfig() },
      ],
    }).compile();

    service = module.get(EmailOtpService);
  });

  describe('send', () => {
    it('stores a hashed bcrypt code under email-otp:<userId> with EX expiry and emails it', async () => {
      await service.send('user-1', 'jane@example.com');

      const otpSetCall = redis.set.mock.calls.find(
        (c) => c[0] === 'email-otp:user-1',
      );
      expect(otpSetCall).toBeDefined();
      expect(otpSetCall).toContain('EX');
      expect(otpSetCall).toContain(600);

      const record = JSON.parse(otpSetCall![1] as string) as {
        codeHash: string;
        attempts: number;
      };
      expect(record.codeHash).toMatch(/^\$2[ab]\$/);
      expect(record.attempts).toBe(0);
      expect(mail.send).toHaveBeenCalledTimes(1);
      expect(mail.send).toHaveBeenCalledWith(
        'jane@example.com',
        'Verify your Moani email address',
        expect.stringMatching(/\d{6}/),
        expect.stringMatching(/\d{6}/),
      );
    });

    it('acquires cooldown atomically with SET email-otp-cooldown:<userId> 1 EX 90 NX before sending', async () => {
      await service.send('user-1', 'jane@example.com');

      expect(redis.set.mock.calls[0]).toEqual([
        'email-otp-cooldown:user-1',
        '1',
        'EX',
        90,
        'NX',
      ]);
    });

    it('concurrent sends produce one success and one 409 ConflictException with retryAfterSeconds', async () => {
      const results = await Promise.allSettled([
        service.send('user-1', 'jane@example.com'),
        service.send('user-1', 'jane@example.com'),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter(
        (r): r is PromiseRejectedResult => r.status === 'rejected',
      );

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(ConflictException);

      const response = (
        rejected[0].reason as ConflictException
      ).getResponse() as Record<string, unknown>;
      expect(response.statusCode).toBe(409);
      expect(response.retryAfterSeconds).toBe(90);
      expect(mail.send).toHaveBeenCalledTimes(1);
    });

    it('rolls back the cooldown key if mail sending fails so the user can retry immediately', async () => {
      mail.send.mockRejectedValueOnce(new Error('Resend unavailable'));

      await expect(service.send('user-1', 'jane@example.com')).rejects.toThrow(
        'Resend unavailable',
      );

      expect(redis.del).toHaveBeenCalledWith('email-otp-cooldown:user-1');
      expect(redis.store.has('email-otp-cooldown:user-1')).toBe(false);

      await expect(
        service.send('user-1', 'jane@example.com'),
      ).resolves.toBeUndefined();
    });

    it('increments email-otp-hourly:<userId>, sets EXPIRE 3600 on first send, and returns 429 on the 6th send in an hour', async () => {
      const userId = 'user-1';

      for (let i = 1; i <= 5; i++) {
        redis.store.delete(`email-otp-cooldown:${userId}`);
        await expect(
          service.send(userId, 'jane@example.com'),
        ).resolves.toBeUndefined();
      }

      expect(redis.expire).toHaveBeenCalledTimes(1);
      expect(redis.expire).toHaveBeenCalledWith(
        `email-otp-hourly:${userId}`,
        3600,
      );

      redis.store.delete(`email-otp-cooldown:${userId}`);
      let caughtError: unknown;
      try {
        await service.send(userId, 'jane@example.com');
      } catch (err) {
        caughtError = err;
      }

      expect(caughtError).toBeInstanceOf(OtpHourlyLimitException);
      const rateErr = caughtError as OtpHourlyLimitException;
      expect(rateErr.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
      expect(rateErr.retryAfter).toBe(3600);
      expect(mail.send).toHaveBeenCalledTimes(5);
      // Cooldown key is rolled back when hourly cap rejects
      expect(redis.store.has(`email-otp-cooldown:${userId}`)).toBe(false);
    });
  });

  describe('verify & assertHasEmail', () => {
    it('throws UnauthorizedException when OTP is missing', async () => {
      await expect(service.verify('user-1', '123456')).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('consumes email-otp:<userId> on matching OTP', async () => {
      const bcrypt = await import('bcrypt');
      const code = '654321';
      redis.store.set('email-otp:user-1', {
        value: JSON.stringify({
          codeHash: await bcrypt.hash(code, 1),
          attempts: 0,
        }),
        ttl: 600,
      });

      await expect(service.verify('user-1', code)).resolves.toBeUndefined();
      expect(redis.del).toHaveBeenCalledWith('email-otp:user-1');
    });

    it('assertHasEmail throws BadRequestException when email is missing', () => {
      expect(() => service.assertHasEmail(null)).toThrow(BadRequestException);
      expect(() => service.assertHasEmail('jane@example.com')).not.toThrow();
    });
  });
});

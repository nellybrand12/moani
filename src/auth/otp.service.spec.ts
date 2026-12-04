/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import {
  ConflictException,
  HttpStatus,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { SmsService } from '../notifications/sms.service';
import { WhatsappService } from '../notifications/whatsapp.service';
import { REDIS_CLIENT } from '../redis/redis.constants';
import { OtpHourlyLimitException } from './otp-rate-limit.util';
import { OtpService } from './otp.service';

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Stateful in-memory Redis mock supporting atomic `SET ... NX`, `INCR`,
 * `EXPIRE`, `TTL`, `GET`, and `DEL` so concurrency and rate-limit tests
 * exercise the exact Redis semantics.
 */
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

const makeSms = () => ({
  send: jest.fn().mockResolvedValue(undefined),
  sendOtp: jest.fn().mockResolvedValue(undefined),
});

const makeWhatsapp = () => ({
  send: jest.fn().mockResolvedValue(undefined),
});

const makeConfig = (otpTtl = '10') => ({
  get: jest.fn().mockReturnValue(otpTtl),
  getOrThrow: jest.fn().mockReturnValue(otpTtl),
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('OtpService', () => {
  let service: OtpService;
  let redis: ReturnType<typeof makeRedis>;
  let sms: ReturnType<typeof makeSms>;
  let whatsapp: ReturnType<typeof makeWhatsapp>;

  beforeEach(async () => {
    redis = makeRedis();
    sms = makeSms();
    whatsapp = makeWhatsapp();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OtpService,
        { provide: REDIS_CLIENT, useValue: redis },
        { provide: SmsService, useValue: sms },
        { provide: WhatsappService, useValue: whatsapp },
        { provide: ConfigService, useValue: makeConfig() },
      ],
    }).compile();

    service = module.get(OtpService);
  });

  // ── send ───────────────────────────────────────────────────────────────────

  describe('send', () => {
    it('stores a hashed code (bcrypt), never the raw code', async () => {
      await service.send('+237600000001');

      const otpSetCall = redis.set.mock.calls.find(
        (c) => c[0] === 'otp:+237600000001',
      );
      expect(otpSetCall).toBeDefined();
      const record = JSON.parse(otpSetCall![1] as string) as {
        codeHash: string;
        attempts: number;
      };

      expect(record.codeHash).toMatch(/^\$2[ab]\$/);
      expect(record.attempts).toBe(0);
    });

    it('stores the record with an EX expiry', async () => {
      await service.send('+237600000001');

      const otpSetCall = redis.set.mock.calls.find(
        (c) => c[0] === 'otp:+237600000001',
      );
      expect(otpSetCall).toContain('EX');
      expect(otpSetCall).toContain(600);
    });

    it('sends an SMS by default after storing the OTP', async () => {
      await service.send('+237600000001');

      expect(sms.sendOtp).toHaveBeenCalledTimes(1);
      expect(sms.sendOtp).toHaveBeenCalledWith({
        phone: '+237600000001',
        code: expect.stringMatching(/^\d{6}$/),
        flow: 'login',
        channel: 'sms',
        expiresInMinutes: 10,
      });
    });

    it('sends via WhatsApp when channel is whatsapp', async () => {
      await service.send('+237600000001', 'whatsapp');

      expect(sms.sendOtp).toHaveBeenCalledTimes(1);
      expect(sms.sendOtp).toHaveBeenCalledWith({
        phone: '+237600000001',
        code: expect.stringMatching(/^\d{6}$/),
        flow: 'login',
        channel: 'whatsapp',
        expiresInMinutes: 10,
      });
    });

    // ── Atomic 90-second cooldown & concurrency ───────────────────────────

    it('acquires cooldown atomically with SET otp-cooldown:<phone> 1 EX 90 NX BEFORE sending', async () => {
      await service.send('+237600000001');

      const firstSetCall = redis.set.mock.calls[0];
      expect(firstSetCall).toEqual([
        'otp-cooldown:+237600000001',
        '1',
        'EX',
        90,
        'NX',
      ]);
    });

    it('two concurrent requests via Promise.all produce exactly one success and one 409 ConflictException', async () => {
      const results = await Promise.allSettled([
        service.send('+237600000001'),
        service.send('+237600000001'),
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
      expect(sms.sendOtp).toHaveBeenCalledTimes(1);
    });

    it('deletes the cooldown key if the send fails so a failed send leaves no cooldown', async () => {
      sms.sendOtp.mockRejectedValueOnce(new Error('Provider unavailable'));

      await expect(service.send('+237600000001')).rejects.toThrow(
        'Provider unavailable',
      );

      expect(redis.del).toHaveBeenCalledWith('otp-cooldown:+237600000001');
      expect(redis.store.has('otp-cooldown:+237600000001')).toBe(false);

      // Subsequent retry succeeds immediately without hitting a 409
      await expect(service.send('+237600000001')).resolves.toBeUndefined();
    });

    // ── Per-phone hourly cap (max 5 / hour) ───────────────────────────────

    it('increments otp-hourly:<phone>, sets EXPIRE 3600 on first increment, and returns 429 on the 6th send in an hour', async () => {
      const phone = '+237600000001';

      for (let i = 1; i <= 5; i++) {
        // Simulate 90s cooldown expiring between legitimate sends within the hour
        redis.store.delete(`otp-cooldown:${phone}`);
        await expect(service.send(phone)).resolves.toBeUndefined();
      }

      expect(redis.expire).toHaveBeenCalledTimes(1);
      expect(redis.expire).toHaveBeenCalledWith(`otp-hourly:${phone}`, 3600);

      // 6th send within the same hour must reject with 429 and Retry-After from TTL
      redis.store.delete(`otp-cooldown:${phone}`);
      let caughtError: unknown;
      try {
        await service.send(phone);
      } catch (err) {
        caughtError = err;
      }

      expect(caughtError).toBeInstanceOf(OtpHourlyLimitException);
      const rateErr = caughtError as OtpHourlyLimitException;
      expect(rateErr.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
      expect(rateErr.retryAfter).toBe(3600);
      expect(sms.sendOtp).toHaveBeenCalledTimes(5);
    });
  });

  // ── verify ─────────────────────────────────────────────────────────────────

  describe('verify', () => {
    it('throws when the key does not exist (expired / never sent / already consumed)', async () => {
      await expect(service.verify('+237600000001', '123456')).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('throws and deletes the key when attempts >= maxAttempts', async () => {
      const record = { codeHash: '$2b$10$placeholder', attempts: 5 };
      redis.store.set('otp:+237600000001', {
        value: JSON.stringify(record),
        ttl: 600,
      });

      await expect(service.verify('+237600000001', '123456')).rejects.toThrow(
        UnauthorizedException,
      );
      expect(redis.del).toHaveBeenCalledWith('otp:+237600000001');
    });

    it('throws, increments attempts with KEEPTTL, and leaves the key on wrong code', async () => {
      const bcrypt = await import('bcrypt');
      const realHash = await bcrypt.hash('654321', 1);
      const record = { codeHash: realHash, attempts: 0 };
      redis.store.set('otp:+237600000001', {
        value: JSON.stringify(record),
        ttl: 600,
      });

      await expect(service.verify('+237600000001', '123456')).rejects.toThrow(
        UnauthorizedException,
      );

      const setArgs = redis.set.mock.calls[0];
      expect(setArgs).toContain('KEEPTTL');

      const updated = JSON.parse(setArgs[1] as string) as {
        attempts: number;
        codeHash: string;
      };
      expect(updated.attempts).toBe(1);
      expect(redis.del).not.toHaveBeenCalled();
    });

    it('deletes the key (consumes the OTP) on correct code', async () => {
      const bcrypt = await import('bcrypt');
      const code = '123456';
      const realHash = await bcrypt.hash(code, 1);
      const record = { codeHash: realHash, attempts: 0 };
      redis.store.set('otp:+237600000001', {
        value: JSON.stringify(record),
        ttl: 600,
      });

      await service.verify('+237600000001', code);

      expect(redis.del).toHaveBeenCalledWith('otp:+237600000001');
    });
  });
});

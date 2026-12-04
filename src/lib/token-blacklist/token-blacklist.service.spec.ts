import { UnauthorizedException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { createHash } from 'crypto';
import { REDIS_CLIENT } from '../../redis/redis.constants';
import { TokenBlacklistService } from './token-blacklist.service';

const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');

/**
 * Shared Redis fake backed by an external store so multiple service
 * instances share the same underlying Redis state.
 */
const makeRedisClient = () => {
  const store = new Map<string, { value: string; ttlSeconds: number }>();

  return {
    store,
    set: jest.fn(
      (key: string, value: string, mode: string, ttlSeconds: number) => {
        if (mode === 'EX') {
          store.set(key, { value, ttlSeconds });
        }
        return Promise.resolve('OK' as const);
      },
    ),
    get: jest.fn((key: string) => {
      const entry = store.get(key);
      return Promise.resolve(entry ? entry.value : null);
    }),
  };
};

describe('TokenBlacklistService (SEC-05)', () => {
  let service: TokenBlacklistService;
  let redis: ReturnType<typeof makeRedisClient>;

  beforeEach(async () => {
    redis = makeRedisClient();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TokenBlacklistService,
        { provide: REDIS_CLIENT, useValue: redis },
      ],
    }).compile();

    service = module.get(TokenBlacklistService);
  });

  describe('revoke', () => {
    it('writes key "bl:<sha256(token)>", value "1", and EX equal to remaining lifetime in seconds', async () => {
      const token = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.sample.signature';
      await service.revoke(token, 45_200); // 45.2 s -> ceil 46 s

      expect(redis.set).toHaveBeenCalledTimes(1);
      expect(redis.set).toHaveBeenCalledWith(
        `bl:${sha256(token)}`,
        '1',
        'EX',
        46,
      );
    });

    it('skips the Redis write if the token is already expired (ttlMs <= 0)', async () => {
      await service.revoke('expired.jwt.token', 0);
      await service.revoke('negative.jwt.token', -5000);

      expect(redis.set).not.toHaveBeenCalled();
    });
  });

  describe('isRevoked', () => {
    it('returns false for a non-blacklisted token', async () => {
      await expect(service.isRevoked('active.jwt.token')).resolves.toBe(false);
    });

    it('returns true for a revoked token', async () => {
      const token = 'revoked.jwt.token';
      await service.revoke(token, 60_000);

      await expect(service.isRevoked(token)).resolves.toBe(true);
    });

    it('still rejects a blacklisted token after a new TokenBlacklistService instance is created (survives restarts / replicas)', async () => {
      const token = 'persisted.jwt.token';
      await service.revoke(token, 120_000);

      // Instantiate a fresh service connected to the same Redis client
      const secondModule: TestingModule = await Test.createTestingModule({
        providers: [
          TokenBlacklistService,
          { provide: REDIS_CLIENT, useValue: redis },
        ],
      }).compile();
      const newServiceInstance = secondModule.get(TokenBlacklistService);

      await expect(newServiceInstance.isRevoked(token)).resolves.toBe(true);
    });

    it('fails closed (logs error and throws 401 UnauthorizedException) if Redis errors during the check', async () => {
      redis.get.mockRejectedValueOnce(new Error('ECONNREFUSED 127.0.0.1:6379'));
      const errorSpy = jest
        .spyOn(
          (service as unknown as { logger: { error: jest.Mock } }).logger,
          'error',
        )
        .mockImplementation(() => undefined);

      await expect(service.isRevoked('any.jwt.token')).rejects.toThrow(
        UnauthorizedException,
      );
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('failing closed'),
        expect.any(String),
      );
    });
  });
});

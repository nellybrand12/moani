import {
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash } from 'crypto';
import type Redis from 'ioredis';
import { REDIS_CLIENT } from '../../redis/redis.constants';

/**
 * TokenBlacklistService — Redis-backed store of revoked JWTs (SEC-05).
 *
 * Keys are stored as `bl:<sha256(token)>` with value `"1"` and an `EX`
 * expiry matching the token's remaining lifetime in seconds.
 *
 * Fail-closed: if Redis errors during a blacklist lookup, `isRevoked`
 * logs the error and throws `UnauthorizedException` (401).
 */
@Injectable()
export class TokenBlacklistService {
  private readonly logger = new Logger(TokenBlacklistService.name);

  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  private key(token: string): string {
    const hash = createHash('sha256').update(token).digest('hex');
    return `bl:${hash}`;
  }

  /**
   * Adds the token's SHA-256 hash to Redis with `EX` equal to the token's
   * remaining lifetime. Skips the write if `ttlMs <= 0` (already expired).
   */
  async revoke(token: string, ttlMs: number): Promise<void> {
    const ttlSeconds = Math.ceil(ttlMs / 1000);
    if (ttlSeconds <= 0) {
      return;
    }

    await this.redis.set(this.key(token), '1', 'EX', ttlSeconds);
  }

  /**
   * Returns `true` if the token has been revoked in Redis.
   *
   * Fails closed: if Redis throws an error during the check, logs the error
   * and throws `UnauthorizedException` (401).
   */
  async isRevoked(token: string): Promise<boolean> {
    try {
      const value = await this.redis.get(this.key(token));
      return value === '1';
    } catch (err) {
      this.logger.error(
        `Redis error while checking token blacklist (failing closed): ${(err as Error)?.message}`,
        (err as Error)?.stack,
      );
      throw new UnauthorizedException('Unable to verify token status');
    }
  }
}

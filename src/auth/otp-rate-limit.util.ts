import { ConflictException, HttpException, HttpStatus } from '@nestjs/common';
import type Redis from 'ioredis';
import { normalizeEmail } from '../common/utils/email.util';

export const OTP_COOLDOWN_SECONDS = 90;
export const OTP_HOURLY_WINDOW_SECONDS = 3600;
export const OTP_HOURLY_MAX = 5;

export const LOGIN_FAIL_WINDOW_SECONDS = 900;
export const LOGIN_FAIL_MAX = 5;

/**
 * Custom 429 exception carrying the dynamic `retryAfter` (in seconds) from
 * the Redis hourly key TTL so `ThrottlerExceptionFilter` can populate the
 * `Retry-After` HTTP header.
 */
export class OtpHourlyLimitException extends HttpException {
  readonly retryAfter: number;

  constructor(retryAfterSeconds: number) {
    const safeRetryAfter =
      retryAfterSeconds > 0 ? retryAfterSeconds : OTP_HOURLY_WINDOW_SECONDS;
    super(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        message:
          'Too many OTP requests for this number. Please try again later.',
        retryAfter: safeRetryAfter,
        retryAfterSeconds: safeRetryAfter,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
    this.retryAfter = safeRetryAfter;
  }
}

/**
 * Custom 429 exception thrown when an identifier reaches 5 failed login
 * attempts within 15 minutes (`login-fail:<normalized phone or email>`).
 */
export class LoginLockoutException extends HttpException {
  readonly retryAfter: number;

  constructor(retryAfterSeconds: number) {
    const safeRetryAfter =
      retryAfterSeconds > 0 ? retryAfterSeconds : LOGIN_FAIL_WINDOW_SECONDS;
    super(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        message: 'Too many failed login attempts. Please try again later.',
        retryAfter: safeRetryAfter,
        retryAfterSeconds: safeRetryAfter,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
    this.retryAfter = safeRetryAfter;
  }
}

/**
 * Normalizes a phone or email login identifier for the `login-fail:<id>` key.
 * Phones are trimmed with internal whitespace stripped; emails are trimmed and lowercased.
 */
export function normalizeLoginIdentifier(dto: {
  phone?: string;
  email?: string;
}): string {
  if (dto.phone) {
    return dto.phone.trim().replace(/\s+/g, '');
  }
  return normalizeEmail(dto.email ?? '');
}

/**
 * Atomically acquires a 90-second cooldown lock (`SET key 1 EX 90 NX`)
 * BEFORE sending an OTP. If the lock already exists (`SET ... NX` returns `null`),
 * reads `redis.ttl(cooldownKey)` and throws `ConflictException` (409) with
 * `retryAfterSeconds`.
 */
export async function acquireAtomicCooldown(
  redis: Redis,
  cooldownKey: string,
  cooldownSeconds = OTP_COOLDOWN_SECONDS,
): Promise<void> {
  const acquired = await redis.set(
    cooldownKey,
    '1',
    'EX',
    cooldownSeconds,
    'NX',
  );

  if (acquired !== 'OK') {
    const ttl = await redis.ttl(cooldownKey);
    const retryAfterSeconds = ttl > 0 ? ttl : cooldownSeconds;
    throw new ConflictException({
      statusCode: HttpStatus.CONFLICT,
      message: 'Please wait before requesting another code.',
      retryAfterSeconds,
    });
  }
}

/**
 * Increments the hourly counter `otp-hourly:<identifier>`, sets `EXPIRE 3600`
 * on the first increment (`count === 1`), and throws `OtpHourlyLimitException` (429)
 * when `count > 5`.
 */
export async function enforceHourlyCap(
  redis: Redis,
  hourlyKey: string,
  maxPerHour = OTP_HOURLY_MAX,
  windowSeconds = OTP_HOURLY_WINDOW_SECONDS,
): Promise<void> {
  const count = await redis.incr(hourlyKey);
  if (count === 1) {
    await redis.expire(hourlyKey, windowSeconds);
  }
  if (count > maxPerHour) {
    const ttl = await redis.ttl(hourlyKey);
    const retryAfterSeconds = ttl > 0 ? ttl : windowSeconds;
    throw new OtpHourlyLimitException(retryAfterSeconds);
  }
}

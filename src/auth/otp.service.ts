import {
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import { randomInt } from 'crypto';
import Redis from 'ioredis';
import { REDIS_CLIENT } from '../redis/redis.constants';
import { SmsService } from '../notifications/sms.service';
import { WhatsappService } from '../notifications/whatsapp.service';
import type { OtpChannel } from './dto/send-otp.dto';
import {
  acquireAtomicCooldown,
  enforceHourlyCap,
  OTP_COOLDOWN_SECONDS,
} from './otp-rate-limit.util';

interface OtpRecord {
  codeHash: string;
  attempts: number;
}

/**
 * OtpService — manages OTP generation, storage (hashed), and verification.
 *
 * Raw codes are never stored. Only bcrypt hashes are persisted.
 * Storage is Redis (Upstash, TLS) with native TTL — no Postgres I/O.
 * TTL comes from OTP_TTL_MINUTES env var (default 10 minutes).
 *
 * Delivery is supported via WhatsApp and SMS to the user's phone number.
 *
 * Rate limiting (three independent layers):
 *  1. Per-IP:    @Throttle on the controller (3 req / 15 min)
 *  2. Per-phone cooldown: Atomic `SET otp-cooldown:<phone> 1 EX 90 NX` BEFORE send.
 *                         Returns 409 with `retryAfterSeconds` from TTL.
 *                         Deleted if the send fails so a failed send never locks out.
 *  3. Per-phone hourly:   `INCR otp-hourly:<phone>` with `EXPIRE 3600` on first increment,
 *                         max 5 per hour. Returns 429 with `Retry-After` from TTL.
 */
@Injectable()
export class OtpService {
  private readonly logger = new Logger(OtpService.name);
  private readonly ttlSeconds: number;
  private readonly maxAttempts = 5;
  private readonly cooldownSeconds = OTP_COOLDOWN_SECONDS;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly sms: SmsService,
    private readonly whatsapp: WhatsappService,
    private readonly config: ConfigService,
  ) {
    this.ttlSeconds = Number(this.config.get('OTP_TTL_MINUTES') ?? 10) * 60;
  }

  private key(phone: string): string {
    return `otp:${phone}`;
  }

  /** Redis key for the per-phone resend cooldown (separate from the OTP key). */
  private cooldownKey(phone: string): string {
    return `otp-cooldown:${phone}`;
  }

  /** Redis key for the per-phone hourly OTP cap. */
  private hourlyKey(phone: string): string {
    return `otp-hourly:${phone}`;
  }

  /**
   * Generates a 6-digit OTP, hashes it, stores it in Redis with TTL,
   * and sends it to the provided phone number via SMS or WhatsApp.
   *
   * 1. Atomically sets `otp-cooldown:<phone>` with `EX 90 NX` before sending.
   *    If already set, throws 409 ConflictException with `retryAfterSeconds` from TTL.
   * 2. Increments `otp-hourly:<phone>` (sets `EXPIRE 3600` on first increment).
   *    If > 5, deletes the cooldown key and throws 429 with `retryAfter` from TTL.
   * 3. Stores the hashed OTP and dispatches via SMS/WhatsApp.
   *    If dispatch fails, deletes the cooldown key so a failed send never locks the user out.
   */
  async send(phone: string, channel: OtpChannel = 'sms'): Promise<void> {
    const cdKey = this.cooldownKey(phone);

    // 1. Atomic 90-second cooldown lock before sending
    await acquireAtomicCooldown(this.redis, cdKey, this.cooldownSeconds);

    try {
      // 2. Per-phone hourly cap (max 5 / hour)
      await enforceHourlyCap(this.redis, this.hourlyKey(phone));

      const code = randomInt(100_000, 1_000_000).toString();
      const codeHash = await bcrypt.hash(code, 10);
      const record: OtpRecord = { codeHash, attempts: 0 };

      // SET + EX stores the record and sets its expiry atomically.
      await this.redis.set(
        this.key(phone),
        JSON.stringify(record),
        'EX',
        this.ttlSeconds,
      );

      await this.sms.sendOtp({
        phone,
        code,
        flow: 'login',
        channel,
        expiresInMinutes: this.ttlSeconds / 60,
      });
    } catch (err) {
      // Delete cooldown key on failure so a failed send never locks the user out.
      await this.redis.del(cdKey);
      throw err;
    }
  }

  /**
   * Verifies a submitted OTP code for a given phone number.
   *
   * Throws UnauthorizedException if:
   *  - no OTP key exists (never sent, expired, or already consumed)
   *  - attempts >= maxAttempts
   *  - the code does not match the stored hash
   *
   * On success, deletes the key so the code can never be replayed.
   */
  async verify(phone: string, code: string): Promise<void> {
    const raw = await this.redis.get(this.key(phone));

    if (!raw) {
      throw new UnauthorizedException(
        'OTP expired or not found, request a new one',
      );
    }

    const record: OtpRecord = JSON.parse(raw) as OtpRecord;

    if (record.attempts >= this.maxAttempts) {
      await this.redis.del(this.key(phone));
      throw new UnauthorizedException(
        'Too many failed attempts — request a new code',
      );
    }

    const isMatch = await bcrypt.compare(code, record.codeHash);

    if (!isMatch) {
      record.attempts += 1;
      await this.redis.set(this.key(phone), JSON.stringify(record), 'KEEPTTL');
      throw new UnauthorizedException('Invalid OTP');
    }

    // Consume immediately so this code can never be replayed.
    await this.redis.del(this.key(phone));
  }
}

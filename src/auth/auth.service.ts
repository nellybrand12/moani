import {
  ConflictException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import Redis from 'ioredis';
import { TokenBlacklistService } from '../lib/token-blacklist/token-blacklist.service';
import { AuditLogService } from '../lib/audit-log/audit-log.service';
import { PrismaService } from '../lib/database/prisma/prisma.service';
import { REDIS_CLIENT } from '../redis/redis.constants';
import { normalizeEmail } from '../common/utils/email.util';
import { UserEntity } from '../users/entities/user.entity';
import type { AdminRegisterDto } from './dto/admin-register.dto';
import type { LoginDto } from './dto/login.dto';
import type { RegisterDto } from './dto/register.dto';
import type { SendOtpDto } from './dto/send-otp.dto';
import type { JwtPayload } from './interfaces/jwt-payload.interface';
import {
  LOGIN_FAIL_MAX,
  LOGIN_FAIL_WINDOW_SECONDS,
  LoginLockoutException,
  normalizeLoginIdentifier,
} from './otp-rate-limit.util';
import { OtpService } from './otp.service';

const BCRYPT_ROUNDS = 10;

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly otpService: OtpService,
    private readonly jwtService: JwtService,
    private readonly blacklist: TokenBlacklistService,
    private readonly auditLog: AuditLogService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  /**
   * Sends an OTP to the given phone number.
   * Throws ConflictException if the phone is already registered.
   */
  async sendOtp(dto: SendOtpDto): Promise<{ message: string }> {
    const existing = await this.prisma.db.user.findUnique({
      where: { phone: dto.phone },
      select: { id: true },
    });

    if (existing) {
      throw new ConflictException('Phone number is already registered');
    }

    await this.otpService.send(dto.phone, dto.channel ?? 'sms');
    return { message: 'OTP sent successfully' };
  }

  /**
   * Registers a new user after OTP verification.
   *
   * Order of operations:
   *  1. Conflict-check (idempotent guard)
   *  2. OTP verify — throws if wrong/expired/consumed
   *  3. Hash password and transactionPin separately
   *  4. Create the user row with isPhoneVerified: true
   *  5. Sign and return a JWT
   *
   * No user row is ever created for an unverified phone.
   */
  async register(
    dto: RegisterDto,
  ): Promise<{ accessToken: string; user: UserEntity }> {
    const existing = await this.prisma.db.user.findUnique({
      where: { phone: dto.phone },
      select: { id: true },
    });

    if (existing) {
      throw new ConflictException('Phone number is already registered');
    }

    // OTP must verify before any DB write — no account if OTP fails
    await this.otpService.verify(dto.phone, dto.otp);

    const [passwordHash, transactionPinHash] = await Promise.all([
      bcrypt.hash(dto.password, BCRYPT_ROUNDS),
      bcrypt.hash(dto.transactionPin, BCRYPT_ROUNDS),
    ]);

    const user = await this.prisma.db.user.create({
      data: {
        phone: dto.phone,
        isPhoneVerified: true,
        email: dto.email ? normalizeEmail(dto.email) : null,
        firstName: dto.firstName,
        lastName: dto.lastName,
        passwordHash,
        dateOfBirth: new Date(dto.dateOfBirth),
        transactionPinHash,
      },
    });

    const accessToken = this.signToken(user.id, user.role);
    return { accessToken, user: new UserEntity(user) };
  }

  /**
   * Creates a new admin on behalf of an already-authenticated admin (SEC-01).
   *
   * Callers MUST be behind JwtAuthGuard + AdminGuard. No OTP is required —
   * the acting admin vouches for the new account, so the phone is stored as
   * unverified and no token is issued for the new admin. The user, its
   * AdminProfile and the AuditLog entry are written in one transaction.
   */
  async registerAdmin(
    dto: AdminRegisterDto,
    actorUserId: string,
  ): Promise<{ user: UserEntity }> {
    const email = normalizeEmail(dto.email);
    await this.assertPhoneAvailable(dto.phone);
    await this.assertEmailAvailable(email);

    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);
    const permissionsLevel = dto.permissionsLevel ?? 1;

    const user = await this.prisma.db.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          phone: dto.phone,
          isPhoneVerified: false,
          email,
          firstName: dto.firstName,
          lastName: dto.lastName,
          passwordHash,
          role: 'ADMIN',
          adminProfile: {
            create: {
              department: dto.department ?? null,
              permissionsLevel,
            },
          },
        },
      });

      await this.auditLog.log(
        actorUserId,
        'ADMIN_CREATED',
        'User',
        created.id,
        { permissionsLevel },
        tx,
      );

      return created;
    });

    return { user: new UserEntity(user) };
  }

  /**
   * Authenticates via email-or-phone + password.
   *
   * Per-identifier lockout (`login-fail:<normalized phone or email>`):
   *  - Incremented on each failed login (unknown identifier, wrong password,
   *    or unverified email); `EXPIRE 900` set on first increment.
   *  - At 5 failures, writes an AuditLog entry and throws `LoginLockoutException`
   *    (429 with `Retry-After` from the key TTL) until the key expires.
   *  - Counts attempts for unknown identifiers identically to known ones so the
   *    endpoint cannot be used to enumerate accounts.
   *  - Resets (`DEL`) the counter on a successful login.
   */
  async login(
    dto: LoginDto,
  ): Promise<{ accessToken: string; user: UserEntity }> {
    const normalizedIdentifier = normalizeLoginIdentifier(dto);
    const failKey = `login-fail:${normalizedIdentifier}`;

    // Check if the identifier is already locked out (>= 5 failures)
    const existingRaw = await this.redis.get(failKey);
    const existingCount = existingRaw ? Number(existingRaw) : 0;
    if (existingCount >= LOGIN_FAIL_MAX) {
      const ttl = await this.redis.ttl(failKey);
      throw new LoginLockoutException(
        ttl > 0 ? ttl : LOGIN_FAIL_WINDOW_SECONDS,
      );
    }

    const user = dto.phone
      ? await this.prisma.db.user.findUnique({ where: { phone: dto.phone } })
      : await this.prisma.db.user.findUnique({
          where: { email: normalizedIdentifier },
        });

    // Email login requires prior verification
    if (dto.email && user && !user.isEmailVerified) {
      await this.recordFailedLogin(failKey, normalizedIdentifier, user.id);
      throw new UnauthorizedException(
        'Email not verified. Please verify your email or log in with your phone number.',
      );
    }

    const isMatch =
      user !== null && (await bcrypt.compare(dto.password, user.passwordHash));

    if (!user || !isMatch) {
      await this.recordFailedLogin(failKey, normalizedIdentifier, user?.id);
      throw new UnauthorizedException('Invalid credentials');
    }

    // Reset failure counter on successful login
    await this.redis.del(failKey);

    const accessToken = this.signToken(user.id, user.role);
    return { accessToken, user: new UserEntity(user) };
  }

  private async recordFailedLogin(
    failKey: string,
    normalizedIdentifier: string,
    userId?: string,
  ): Promise<void> {
    const count = await this.redis.incr(failKey);
    if (count === 1) {
      await this.redis.expire(failKey, LOGIN_FAIL_WINDOW_SECONDS);
    }

    if (count >= LOGIN_FAIL_MAX) {
      const ttl = await this.redis.ttl(failKey);
      const retryAfter = ttl > 0 ? ttl : LOGIN_FAIL_WINDOW_SECONDS;

      if (count === LOGIN_FAIL_MAX) {
        await this.auditLog.log(
          userId ?? 'anonymous',
          'LOGIN_IDENTIFIER_LOCKED',
          userId ? 'User' : 'LoginIdentifier',
          userId ?? normalizedIdentifier,
          {
            identifier: normalizedIdentifier,
            failures: count,
            lockoutSeconds: retryAfter,
          },
        );
      }

      throw new LoginLockoutException(retryAfter);
    }
  }

  /**
   * Revokes the provided JWT so it cannot be used again.
   *
   * Decodes the token to read the `exp` claim and computes the remaining
   * TTL so the blacklist entry is automatically cleaned up when the token
   * would have expired anyway.
   */
  async logout(token: string): Promise<{ message: string }> {
    const decoded = this.jwtService.decode<{ exp?: number }>(token);
    const nowSec = Math.floor(Date.now() / 1000);
    const expSec = decoded?.exp ?? nowSec;
    const ttlMs = Math.max((expSec - nowSec) * 1000, 0);

    await this.blacklist.revoke(token, ttlMs);
    return { message: 'Logged out successfully' };
  }

  // ── Private helpers ──────────────────────────────────────────────────────

  private signToken(sub: string, role: string): string {
    const payload: JwtPayload = { sub, role: role as JwtPayload['role'] };
    return this.jwtService.sign(payload);
  }

  private async assertPhoneAvailable(phone: string): Promise<void> {
    const existing = await this.prisma.db.user.findUnique({
      where: { phone },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException('Phone number is already registered');
    }
  }

  private async assertEmailAvailable(email: string): Promise<void> {
    const existing = await this.prisma.db.user.findUnique({
      where: { email },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException('Email is already registered');
    }
  }
}

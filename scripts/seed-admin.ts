/**
 * seed-admin — creates the first ADMIN (with AdminProfile). SEC-01.
 *
 * Usage:  npm run seed:admin
 * Env:    SEED_ADMIN_EMAIL, SEED_ADMIN_PHONE, SEED_ADMIN_PASSWORD,
 *         SEED_ADMIN_FULL_NAME   (+ DATABASE_URL)
 *
 * Idempotent: re-running never creates duplicates and never changes an
 * existing admin's password. It refuses to promote an existing non-admin.
 */
import 'reflect-metadata';
import * as bcrypt from 'bcrypt';
import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { PrismaModule } from '../src/lib/database/prisma/prisma.module';
import { PrismaService } from '../src/lib/database/prisma/prisma.service';
import { normalizeEmail } from '../src/common/utils/email.util';
import type { PrismaClient } from '../generated/prisma/client';

const BCRYPT_ROUNDS = 10;
const SEED_PERMISSIONS_LEVEL = 10;

export interface SeedAdminInput {
  email: string;
  phone: string;
  password: string;
  fullName: string;
}

export type SeedAdminResult = 'created' | 'profile-created' | 'exists';

export function readSeedInput(env: NodeJS.ProcessEnv): SeedAdminInput {
  const input = {
    email: env.SEED_ADMIN_EMAIL
      ? normalizeEmail(env.SEED_ADMIN_EMAIL)
      : undefined,
    phone: env.SEED_ADMIN_PHONE?.trim(),
    password: env.SEED_ADMIN_PASSWORD,
    fullName: env.SEED_ADMIN_FULL_NAME?.trim(),
  };
  const names: Record<string, string> = {
    email: 'SEED_ADMIN_EMAIL',
    phone: 'SEED_ADMIN_PHONE',
    password: 'SEED_ADMIN_PASSWORD',
    fullName: 'SEED_ADMIN_FULL_NAME',
  };
  const missing = Object.entries(input)
    .filter(([, v]) => !v)
    .map(([k]) => names[k]);
  if (missing.length) {
    throw new Error(`Missing required env vars: ${missing.join(', ')}`);
  }
  if (input.password!.length < 8) {
    throw new Error('SEED_ADMIN_PASSWORD must be at least 8 characters');
  }
  return input as SeedAdminInput;
}

export async function seedAdmin(
  db: PrismaClient,
  input: SeedAdminInput,
): Promise<SeedAdminResult> {
  const existing = await db.user.findFirst({
    where: { OR: [{ phone: input.phone }, { email: input.email }] },
    include: { adminProfile: true },
  });

  if (existing) {
    if (existing.role !== 'ADMIN') {
      throw new Error(
        `A non-admin user (${existing.id}) already uses this phone/email; refusing to promote it.`,
      );
    }
    if (existing.adminProfile) return 'exists';
    await db.adminProfile.create({
      data: { userId: existing.id, permissionsLevel: SEED_PERMISSIONS_LEVEL },
    });
    return 'profile-created';
  }

  const [firstName, ...rest] = input.fullName.split(/\s+/);
  const lastName = rest.join(' ') || firstName;
  const passwordHash = await bcrypt.hash(input.password, BCRYPT_ROUNDS);

  await db.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        phone: input.phone,
        email: input.email,
        isPhoneVerified: true,
        firstName,
        lastName,
        passwordHash,
        role: 'ADMIN',
        adminProfile: { create: { permissionsLevel: SEED_PERMISSIONS_LEVEL } },
      },
    });
    // Bootstrap: the seeded admin is its own actor.
    await tx.auditLog.create({
      data: {
        actorUserId: user.id,
        action: 'ADMIN_CREATED',
        targetType: 'User',
        targetId: user.id,
        metadata: { permissionsLevel: SEED_PERMISSIONS_LEVEL, source: 'seed' },
      },
    });
  });
  return 'created';
}

async function main(): Promise<void> {
  const input = readSeedInput(process.env);
  const app = await NestFactory.createApplicationContext(PrismaModule, {
    logger: ['error', 'warn'],
  });
  try {
    const result = await seedAdmin(app.get(PrismaService).db, input);
    console.log(`seed:admin → ${result} (${input.email})`);
  } finally {
    await app.close();
  }
}

if (require.main === module) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}

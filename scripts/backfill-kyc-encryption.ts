/**
 * backfill-kyc-encryption — encrypts existing plaintext rows for
 * `KycProfile.idDocumentNumber` and `Business.taxId` (SEC-04).
 *
 * Defaults to DRY-RUN mode (no database writes). Pass `--apply` (or `APPLY=true`)
 * to persist encrypted ciphertexts.
 *
 * Usage:
 *   npm run backfill:kyc-encryption              # dry-run first (default)
 *   npm run backfill:kyc-encryption -- --apply   # apply changes
 *
 * Idempotent: skips null values and any value already starting with "v1:".
 * Never logs raw `idDocumentNumber` or `taxId` values.
 */
import 'reflect-metadata';
import 'dotenv/config';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { CryptoModule } from '../src/lib/crypto/crypto.module';
import { EncryptionService } from '../src/lib/crypto/encryption.service';
import { PrismaModule } from '../src/lib/database/prisma/prisma.module';
import { PrismaService } from '../src/lib/database/prisma/prisma.service';
import type { PrismaClient } from '../generated/prisma/client';

export interface BackfillOptions {
  dryRun?: boolean;
}

export interface BackfillStats {
  dryRun: boolean;
  profilesScanned: number;
  profilesEncrypted: number;
  profilesSkipped: number;
  businessesScanned: number;
  businessesEncrypted: number;
  businessesSkipped: number;
}

export async function backfillKycEncryption(
  db: Pick<PrismaClient, 'kycProfile' | 'business'>,
  encryption: EncryptionService,
  options: BackfillOptions = {},
): Promise<BackfillStats> {
  const dryRun = options.dryRun ?? true;

  const stats: BackfillStats = {
    dryRun,
    profilesScanned: 0,
    profilesEncrypted: 0,
    profilesSkipped: 0,
    businessesScanned: 0,
    businessesEncrypted: 0,
    businessesSkipped: 0,
  };

  // 1. Backfill KycProfile.idDocumentNumber
  const profiles = await db.kycProfile.findMany({
    where: { idDocumentNumber: { not: null } },
    select: { id: true, idDocumentNumber: true },
  });

  stats.profilesScanned = profiles.length;
  for (const profile of profiles) {
    const val = profile.idDocumentNumber;
    if (!val || encryption.isEncrypted(val)) {
      stats.profilesSkipped += 1;
      continue;
    }

    const ciphertext = encryption.encrypt(val);
    if (!dryRun) {
      await db.kycProfile.update({
        where: { id: profile.id },
        data: { idDocumentNumber: ciphertext },
      });
    }
    stats.profilesEncrypted += 1;
  }

  // 2. Backfill Business.taxId
  const businesses = await db.business.findMany({
    where: { taxId: { not: null } },
    select: { id: true, taxId: true },
  });

  stats.businessesScanned = businesses.length;
  for (const business of businesses) {
    const val = business.taxId;
    if (!val || encryption.isEncrypted(val)) {
      stats.businessesSkipped += 1;
      continue;
    }

    const ciphertext = encryption.encrypt(val);
    if (!dryRun) {
      await db.business.update({
        where: { id: business.id },
        data: { taxId: ciphertext },
      });
    }
    stats.businessesEncrypted += 1;
  }

  return stats;
}

async function main(): Promise<void> {
  const applyFlag =
    process.argv.includes('--apply') ||
    process.env['APPLY']?.toLowerCase() === 'true';
  const dryRun = !applyFlag;

  const app = await NestFactory.createApplicationContext(
    {
      module: class BackfillRootModule {},
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        PrismaModule,
        CryptoModule,
      ],
    },
    { logger: ['error', 'warn'] },
  );

  try {
    const prisma = app.get(PrismaService);
    const encryption = app.get(EncryptionService);
    const stats = await backfillKycEncryption(prisma.db, encryption, {
      dryRun,
    });
    console.log(
      `backfill:kyc-encryption (${stats.dryRun ? 'DRY-RUN' : 'APPLIED'}) → ` +
        `profiles: ${stats.profilesEncrypted} encrypted / ${stats.profilesSkipped} skipped (${stats.profilesScanned} scanned); ` +
        `businesses: ${stats.businessesEncrypted} encrypted / ${stats.businessesSkipped} skipped (${stats.businessesScanned} scanned)`,
    );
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


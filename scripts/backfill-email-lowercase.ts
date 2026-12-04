/**
 * backfill-email-lowercase — normalizes (trims + lowercases) existing
 * `users.email` rows so email lookups match regardless of original casing.
 *
 * Defaults to DRY-RUN mode (no database writes). Pass `--apply` (or `APPLY=true`)
 * to persist normalized emails.
 *
 * Usage:
 *   npm run backfill:email-lowercase              # dry-run first (default)
 *   npm run backfill:email-lowercase -- --apply   # apply changes
 *
 * Collision safety: groups rows by `normalizeEmail(email)`. Whenever 2+ rows
 * map to the same normalized email, none of the colliding rows are overwritten
 * and the collision is reported for manual resolution.
 */
import 'reflect-metadata';
import 'dotenv/config';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { PrismaClient } from '../generated/prisma/client';
import { normalizeEmail } from '../src/common/utils/email.util';
import { PrismaModule } from '../src/lib/database/prisma/prisma.module';
import { PrismaService } from '../src/lib/database/prisma/prisma.service';

export interface BackfillEmailOptions {
  dryRun?: boolean;
}

export interface EmailCollisionRow {
  id: string;
  email: string;
}

export interface EmailCollision {
  normalizedEmail: string;
  rows: EmailCollisionRow[];
}

export interface BackfillEmailStats {
  dryRun: boolean;
  scanned: number;
  updated: number;
  skippedAlreadyNormalized: number;
  skippedCollisions: number;
  collisions: EmailCollision[];
}

export async function backfillEmailLowercase(
  db: Pick<PrismaClient, 'user'>,
  options: BackfillEmailOptions = {},
): Promise<BackfillEmailStats> {
  const dryRun = options.dryRun ?? true;

  const users = await db.user.findMany({
    where: { email: { not: null } },
    select: { id: true, email: true },
  });

  const groups = new Map<string, EmailCollisionRow[]>();
  for (const user of users) {
    if (!user.email) continue;
    const normalized = normalizeEmail(user.email);
    const list = groups.get(normalized) ?? [];
    list.push({ id: user.id, email: user.email });
    groups.set(normalized, list);
  }

  const stats: BackfillEmailStats = {
    dryRun,
    scanned: users.length,
    updated: 0,
    skippedAlreadyNormalized: 0,
    skippedCollisions: 0,
    collisions: [],
  };

  for (const [normalizedEmail, rows] of groups.entries()) {
    if (rows.length > 1) {
      stats.collisions.push({ normalizedEmail, rows });
      stats.skippedCollisions += rows.length;
      continue;
    }

    const row = rows[0];
    if (row.email === normalizedEmail) {
      stats.skippedAlreadyNormalized += 1;
      continue;
    }

    if (!dryRun) {
      await db.user.update({
        where: { id: row.id },
        data: { email: normalizedEmail },
      });
    }
    stats.updated += 1;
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
      module: class BackfillEmailRootModule {},
      imports: [ConfigModule.forRoot({ isGlobal: true }), PrismaModule],
    },
    { logger: ['error', 'warn'] },
  );

  try {
    const prisma = app.get(PrismaService);
    const stats = await backfillEmailLowercase(prisma.db, { dryRun });

    console.log(
      `backfill:email-lowercase (${stats.dryRun ? 'DRY-RUN' : 'APPLIED'}) → ` +
        `scanned: ${stats.scanned}, ` +
        `${stats.dryRun ? 'would update' : 'updated'}: ${stats.updated}, ` +
        `already normalized: ${stats.skippedAlreadyNormalized}, ` +
        `collisions: ${stats.collisions.length} (${stats.skippedCollisions} rows skipped)`,
    );

    for (const collision of stats.collisions) {
      const details = collision.rows
        .map((r) => `${r.id} (${r.email})`)
        .join(', ');
      console.warn(
        `[COLLISION] normalized="${collision.normalizedEmail}" → rows: ${details}`,
      );
    }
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

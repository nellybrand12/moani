import { plainToInstance } from 'class-transformer';
import { backfillEmailLowercase } from '../../../scripts/backfill-email-lowercase';
import { AdminRegisterDto } from '../../auth/dto/admin-register.dto';
import { LoginDto } from '../../auth/dto/login.dto';
import { RegisterDto } from '../../auth/dto/register.dto';
import { AddBusinessDto } from '../../module/business/dto/add-business.dto';
import { UpdateUserDto } from '../../users/dto/update-user.dto';
import { normalizeEmail } from './email.util';

describe('Email Normalization & Backfill', () => {
  describe('normalizeEmail()', () => {
    it('trims whitespace and lowercases strings', () => {
      expect(normalizeEmail('  Jane.Doe@Example.COM  ')).toBe(
        'jane.doe@example.com',
      );
    });

    it('passes null and undefined through unchanged', () => {
      expect(normalizeEmail(null)).toBeNull();
      expect(normalizeEmail(undefined)).toBeUndefined();
    });
  });

  describe('@NormalizeEmail() DTO transforms', () => {
    it('normalizes email on RegisterDto, AdminRegisterDto, LoginDto, UpdateUserDto, and AddBusinessDto', () => {
      const registerDto = plainToInstance(RegisterDto, {
        email: '  Alice.Smith@Example.COM ',
      });
      const adminDto = plainToInstance(AdminRegisterDto, {
        email: '  Admin.One@MOANI.app ',
      });
      const loginDto = plainToInstance(LoginDto, {
        email: '  LOGIN.User@Example.COM ',
      });
      const updateDto = plainToInstance(UpdateUserDto, {
        email: '  New.Email@Example.COM ',
      });
      const businessDto = plainToInstance(AddBusinessDto, {
        businessEmail: '  Shop@Example.COM ',
      });

      expect(registerDto.email).toBe('alice.smith@example.com');
      expect(adminDto.email).toBe('admin.one@moani.app');
      expect(loginDto.email).toBe('login.user@example.com');
      expect(updateDto.email).toBe('new.email@example.com');
      expect(businessDto.businessEmail).toBe('shop@example.com');
    });
  });

  describe('backfillEmailLowercase()', () => {
    const makeMockDb = (
      initialRows: Array<{ id: string; email: string | null }>,
    ) => {
      const rows = initialRows.map((r) => ({ ...r }));
      const db = {
        user: {
          findMany: jest.fn(() =>
            Promise.resolve(
              rows.filter((r) => r.email !== null).map((r) => ({ ...r })),
            ),
          ),
          update: jest.fn(
            ({
              where,
              data,
            }: {
              where: { id: string };
              data: { email: string };
            }) => {
              const target = rows.find((r) => r.id === where.id);
              if (target) target.email = data.email;
              return Promise.resolve(target);
            },
          ),
        },
      };
      return { db, rows };
    };

    it('defaults to dry-run mode and reports counts without modifying the database', async () => {
      const { db, rows } = makeMockDb([
        { id: 'u1', email: 'Mixed.Case@Example.COM' },
        { id: 'u2', email: 'already@example.com' },
        { id: 'u3', email: '  padded@Example.com ' },
      ]);

      const stats = await backfillEmailLowercase(
        db as unknown as Parameters<typeof backfillEmailLowercase>[0],
      );

      expect(stats).toEqual({
        dryRun: true,
        scanned: 3,
        updated: 2,
        skippedAlreadyNormalized: 1,
        skippedCollisions: 0,
        collisions: [],
      });
      expect(db.user.update).not.toHaveBeenCalled();
      expect(rows[0].email).toBe('Mixed.Case@Example.COM');
      expect(rows[2].email).toBe('  padded@Example.com ');
    });

    it('detects case-only collisions, reports them, and never overwrites colliding rows even with --apply', async () => {
      const { db, rows } = makeMockDb([
        { id: 'u-collide-1', email: 'Alice@Example.com' },
        { id: 'u-collide-2', email: 'alice@example.com' },
        { id: 'u-clean-mixed', email: 'Bob@Example.COM' },
        { id: 'u-clean-ok', email: 'carol@example.com' },
      ]);

      const dryStats = await backfillEmailLowercase(
        db as unknown as Parameters<typeof backfillEmailLowercase>[0],
        { dryRun: true },
      );
      expect(dryStats.collisions).toEqual([
        {
          normalizedEmail: 'alice@example.com',
          rows: [
            { id: 'u-collide-1', email: 'Alice@Example.com' },
            { id: 'u-collide-2', email: 'alice@example.com' },
          ],
        },
      ]);
      expect(dryStats.skippedCollisions).toBe(2);
      expect(dryStats.updated).toBe(1);
      expect(db.user.update).not.toHaveBeenCalled();

      const applyStats = await backfillEmailLowercase(
        db as unknown as Parameters<typeof backfillEmailLowercase>[0],
        { dryRun: false },
      );
      expect(applyStats).toEqual({
        dryRun: false,
        scanned: 4,
        updated: 1,
        skippedAlreadyNormalized: 1,
        skippedCollisions: 2,
        collisions: [
          {
            normalizedEmail: 'alice@example.com',
            rows: [
              { id: 'u-collide-1', email: 'Alice@Example.com' },
              { id: 'u-collide-2', email: 'alice@example.com' },
            ],
          },
        ],
      });

      // Only u-clean-mixed was updated; colliding rows stayed untouched
      expect(db.user.update).toHaveBeenCalledTimes(1);
      expect(db.user.update).toHaveBeenCalledWith({
        where: { id: 'u-clean-mixed' },
        data: { email: 'bob@example.com' },
      });
      expect(rows.find((r) => r.id === 'u-collide-1')?.email).toBe(
        'Alice@Example.com',
      );
      expect(rows.find((r) => r.id === 'u-collide-2')?.email).toBe(
        'alice@example.com',
      );
    });
  });
});

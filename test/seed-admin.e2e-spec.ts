import type { PrismaClient } from '../generated/prisma/client';
import { readSeedInput, seedAdmin } from '../scripts/seed-admin';

interface MockUserRow {
  id: string;
  phone: string;
  email: string | null;
  role: string;
  [key: string]: unknown;
}

interface MockAdminProfileRow {
  userId: string;
  [key: string]: unknown;
}

interface FindFirstArgs {
  where: { OR: Array<{ phone?: string; email?: string }> };
}

interface CreateUserArgs {
  data: {
    phone: string;
    email?: string | null;
    role: string;
    adminProfile?: { create: Record<string, unknown> };
    [key: string]: unknown;
  };
}

/** Minimal in-memory stand-in for the Prisma client. */
function makeDb() {
  const users: MockUserRow[] = [];
  const profiles: MockAdminProfileRow[] = [];
  const logs: Array<Record<string, unknown>> = [];
  const txClient = {
    user: {
      findFirst: jest.fn(({ where }: FindFirstArgs) => {
        const u = users.find((x) =>
          where.OR.some((c) => c.phone === x.phone || c.email === x.email),
        );
        return Promise.resolve(
          u
            ? {
                ...u,
                adminProfile: profiles.find((p) => p.userId === u.id) ?? null,
              }
            : null,
        );
      }),
      create: jest.fn(({ data }: CreateUserArgs) => {
        const { adminProfile, ...rest } = data;
        const u: MockUserRow = {
          id: `u${users.length + 1}`,
          ...rest,
          email: rest.email ?? null,
        };
        users.push(u);
        if (adminProfile) {
          profiles.push({ userId: u.id, ...adminProfile.create });
        }
        return Promise.resolve(u);
      }),
    },
    adminProfile: {
      create: jest.fn(({ data }: { data: MockAdminProfileRow }) => {
        profiles.push(data);
        return Promise.resolve(data);
      }),
    },
    auditLog: {
      create: jest.fn(({ data }: { data: Record<string, unknown> }) => {
        logs.push(data);
        return Promise.resolve(data);
      }),
    },
  };
  const api = {
    ...txClient,
    $transaction: <T>(cb: (tx: typeof txClient) => T): T => cb(txClient),
  };
  return {
    api: api as unknown as PrismaClient,
    users,
    profiles,
    logs,
  };
}

const input = {
  email: 'root@example.com',
  phone: '+237670000001',
  password: 'Secure1pass',
  fullName: 'Root Admin',
};

describe('seed-admin', () => {
  it('runs twice without duplicating', async () => {
    const { api, users, profiles, logs } = makeDb();
    expect(await seedAdmin(api, input)).toBe('created');
    expect(await seedAdmin(api, input)).toBe('exists');
    expect(users).toHaveLength(1);
    expect(profiles).toHaveLength(1);
    expect(logs).toHaveLength(1);
    expect(users[0].role).toBe('ADMIN');
  });

  it('refuses to promote an existing non-admin', async () => {
    const { api, users } = makeDb();
    users.push({ id: 'x', phone: input.phone, email: 'o@x.com', role: 'USER' });
    await expect(seedAdmin(api, input)).rejects.toThrow(/refusing to promote/);
  });

  it('requires all env vars', () => {
    expect(() => readSeedInput({})).toThrow(/SEED_ADMIN_EMAIL/);
  });
});

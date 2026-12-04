-- Migrate all existing MERCHANT users to USER before narrowing the Role enum.
UPDATE "users" SET "role" = 'USER' WHERE "role" = 'MERCHANT';

-- Recreate Role enum with only USER and ADMIN.
ALTER TYPE "Role" RENAME TO "Role_old";
CREATE TYPE "Role" AS ENUM ('USER', 'ADMIN');
ALTER TABLE "users" ALTER COLUMN "role" DROP DEFAULT;
ALTER TABLE "users" ALTER COLUMN "role" TYPE "Role" USING ("role"::text::"Role");
ALTER TABLE "users" ALTER COLUMN "role" SET DEFAULT 'USER';
DROP TYPE "Role_old";

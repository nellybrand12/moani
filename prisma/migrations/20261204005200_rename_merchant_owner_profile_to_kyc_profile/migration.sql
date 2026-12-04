-- Rename merchant_owner_profiles to kyc_profiles while preserving all existing rows.
ALTER TABLE "merchant_owner_profiles" RENAME TO "kyc_profiles";

-- Rename primary key constraint, unique index, and foreign key constraint to match KycProfile.
ALTER TABLE "kyc_profiles" RENAME CONSTRAINT "merchant_owner_profiles_pkey" TO "kyc_profiles_pkey";
ALTER INDEX "merchant_owner_profiles_userId_key" RENAME TO "kyc_profiles_userId_key";
ALTER TABLE "kyc_profiles" RENAME CONSTRAINT "merchant_owner_profiles_userId_fkey" TO "kyc_profiles_userId_fkey";

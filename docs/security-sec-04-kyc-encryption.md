# SEC-04 — Application-Layer Encryption for KYC & KYB Identifiers

## Problem
`MerchantOwnerProfile.idDocumentNumber` (government ID / passport / driver's license number) and `Business.taxId` (corporate tax identifier) were stored as plaintext `TEXT` columns in PostgreSQL. A database snapshot exposure or read leak would expose raw identity and tax numbers.

## Fix

### 1. `EncryptionService` (`src/lib/crypto/encryption.service.ts`) & `CryptoModule`
- Registered globally via `@Global()` `CryptoModule` in `AppModule`.
- Uses **AES-256-GCM** (`crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 })`) with a fresh 12-byte (96-bit) cryptographically random IV per encryption call.
- Reads `ENCRYPTION_KEY` via `ConfigService.getOrThrow<string>('ENCRYPTION_KEY')` and validates that it base64-decodes to exactly **32 bytes** (256 bits).
- **Ciphertext format:**
  ```
  v1:<iv_base64>:<tag_base64>:<ciphertext_base64>
  ```
  The `v1:` prefix enables seamless future key rotation (e.g. introducing `v2:`) and allows idempotent detection of already-encrypted values.

### 2. Service-Layer Encryption, Response Exclusion & Admin Review Decryption
- **Write path (`MerchantService`):** Encrypts `idDocumentNumber` (`updateKycDocument`) and `taxId` (`addBusiness`, `updateBusinessTaxId`) via `EncryptionService.encrypt()` before persisting to PostgreSQL. Neither value is ever logged.
- **Response serialization (`MerchantOwnerProfileEntity`, `BusinessEntity`):** Uses `@Exclude()` from `class-transformer` (enforced by the global `ClassSerializerInterceptor` in `main.ts`) so merchant-facing endpoints (`GET /merchants/profile`, `GET /merchants/businesses`, `POST /merchants/businesses`) never return `idDocumentNumber` or `taxId`.
- **Admin KYC/KYB review (`AdminService`):** `getMerchantProfileForKycReview()` and `getBusinessForKybReview()` decrypt `idDocumentNumber` and `taxId` on demand exclusively for authorized admin review workflows.

### 3. Unique Constraints & Blind-Index Verification
Verified against `prisma/schema.prisma`, `prisma/migrations/`, and all `src/` services:
- `MerchantOwnerProfile.idDocumentNumber` (`String?`) has **no** `@unique` constraint, no `@@index`, and is never used in a `WHERE` clause lookup.
- `Business.taxId` (`String?`) has **no** `@unique` constraint, no `@@index`, and is never used in a `WHERE` clause lookup.
- Therefore, no HMAC-SHA256 blind-index column is required at this time. (If uniqueness or lookup by document/tax number is introduced in the future, add an `idDocumentNumberBlindIndex` / `taxIdBlindIndex` column computed via `createHmac('sha256', BLIND_INDEX_KEY).update(normalizedValue).digest('hex')` rather than querying ciphertext.)

### 4. Private Storage Paths & Short-Lived Signed URLs for Document Uploads
- `MerchantOwnerProfile.idDocumentUrl` and `Business.registrationDocumentUrl` must **never** store public bucket URLs.
- Instead, they store only the **private-bucket object path** (e.g. `kyc/<userId>/<uuid>.jpg` or `kyb/<businessId>/<uuid>.pdf` in a private Supabase Storage / S3 bucket).
- When an authenticated admin opens a KYC/KYB review screen, the backend generates a **short-lived presigned URL** (e.g. 5–15 minute TTL) on demand rather than persisting a permanent public URL.

### 5. Idempotent Backfill Script (`scripts/backfill-kyc-encryption.ts`)
Encrypts any existing plaintext rows in `merchant_owner_profiles.idDocumentNumber` and `businesses.taxId` while skipping `null` values and any value already starting with `v1:`.

**Step 1 — Run in Dry-Run Mode First (Default, No DB Writes):**
```bash
npm run backfill:kyc-encryption
```

**Step 2 — Apply Encryption:**
```bash
npm run backfill:kyc-encryption -- --apply
# or on Railway:
railway run npm run backfill:kyc-encryption -- --apply
```

## Key Generation & Rotation Steps

### Generating a New 32-Byte Base64 Key
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```
Set the output in `.env` and Railway service variables as `ENCRYPTION_KEY`.

### Key Rotation Procedure (`v1:` → `v2:`)
1. Generate a new 32-byte base64 key and set it as `ENCRYPTION_KEY` (current `v2`), while keeping the previous key in `ENCRYPTION_KEY_V1`.
2. Update `EncryptionService`:
   - `encrypt()` writes `v2:<iv>:<tag>:<data>` using the new key.
   - `decrypt()` inspects the prefix (`v1:` vs `v2:`) and selects the corresponding key (`ENCRYPTION_KEY_V1` for `v1:`, `ENCRYPTION_KEY` for `v2:`).
3. Run the backfill script updated to re-encrypt `v1:` rows into `v2:`.
4. Once `0` rows remain with the `v1:` prefix, remove `ENCRYPTION_KEY_V1` from environment variables.

## Tests
`src/lib/crypto/encryption.service.spec.ts` covers:
- Round-trip encryption and decryption (`v1:<iv>:<tag>:<data>`).
- Tamper detection (flipped ciphertext bytes and flipped GCM auth tag bytes throw).
- Wrong key failure (decrypting with a different 32-byte key throws).
- Entity `@Exclude()` serialization stripping `idDocumentNumber` and `taxId`.
- Backfill script dry-run mode and multi-run idempotency.

Run with:
```bash
npx jest src/lib/crypto/encryption.service.spec.ts
```


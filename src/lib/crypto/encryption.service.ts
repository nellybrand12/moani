import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12; // 96-bit IV recommended by NIST for AES-GCM
const AUTH_TAG_BYTES = 16; // 128-bit authentication tag
const KEY_BYTES = 32; // 256-bit key
const VERSION_PREFIX = 'v1:';

/**
 * EncryptionService — application-layer AES-256-GCM authenticated encryption
 * for sensitive PII / KYC fields (`KycProfile.idDocumentNumber`,
 * `Business.taxId`) (SEC-04).
 *
 * Key: `ENCRYPTION_KEY` (base64-encoded 32-byte key, read via `config.getOrThrow`).
 * Ciphertext format: `v1:<iv_base64>:<tag_base64>:<ciphertext_base64>`
 */
@Injectable()
export class EncryptionService {
  private readonly key: Buffer;

  constructor(private readonly config: ConfigService) {
    const rawKey = this.config.getOrThrow<string>('ENCRYPTION_KEY').trim();
    const decoded = Buffer.from(rawKey, 'base64');

    if (decoded.length !== KEY_BYTES) {
      throw new Error(
        `ENCRYPTION_KEY must decode to exactly ${KEY_BYTES} bytes (256 bits) from base64; got ${decoded.length} bytes.`,
      );
    }

    this.key = decoded;
  }

  /**
   * Returns true if the value already starts with the `v1:` ciphertext prefix.
   */
  isEncrypted(value: string | null | undefined): boolean {
    return typeof value === 'string' && value.startsWith(VERSION_PREFIX);
  }

  /**
   * Encrypts a plaintext string using AES-256-GCM with a fresh 12-byte random IV.
   * Returns `v1:<iv>:<tag>:<data>` (each segment base64-encoded).
   * If the input is already prefixed with `v1:`, returns it unchanged.
   */
  encrypt(plaintext: string): string {
    if (this.isEncrypted(plaintext)) {
      return plaintext;
    }

    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.key, iv, {
      authTagLength: AUTH_TAG_BYTES,
    });

    const encrypted = Buffer.concat([
      cipher.update(plaintext, 'utf8'),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();

    return `v1:${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
  }

  /**
   * Decrypts a `v1:<iv>:<tag>:<data>` ciphertext string and verifies the GCM
   * authentication tag. Throws an error on malformed input, tampered ciphertext/tag/IV,
   * or wrong key.
   */
  decrypt(ciphertext: string): string {
    if (!this.isEncrypted(ciphertext)) {
      throw new Error(
        'Invalid ciphertext format: expected "v1:<iv>:<tag>:<data>"',
      );
    }

    const parts = ciphertext.split(':');
    if (parts.length !== 4 || parts[0] !== 'v1') {
      throw new Error(
        'Invalid ciphertext format: expected 4 colon-separated segments',
      );
    }

    const [, ivB64, tagB64, dataB64] = parts;
    const iv = Buffer.from(ivB64, 'base64');
    const authTag = Buffer.from(tagB64, 'base64');
    const data = Buffer.from(dataB64, 'base64');

    if (iv.length !== IV_BYTES) {
      throw new Error('Invalid ciphertext IV length');
    }
    if (authTag.length !== AUTH_TAG_BYTES) {
      throw new Error('Invalid ciphertext auth tag length');
    }

    const decipher = createDecipheriv(ALGORITHM, this.key, iv, {
      authTagLength: AUTH_TAG_BYTES,
    });
    decipher.setAuthTag(authTag);

    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
    return decrypted.toString('utf8');
  }
}

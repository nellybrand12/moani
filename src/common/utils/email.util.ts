import { Transform } from 'class-transformer';

/**
 * Normalizes an email address by trimming surrounding whitespace and
 * lowercasing all characters. Non-string inputs pass through unchanged.
 */
export function normalizeEmail(email: string): string;
export function normalizeEmail(
  email: string | null | undefined,
): string | null | undefined;
export function normalizeEmail(
  email: string | null | undefined,
): string | null | undefined {
  if (typeof email !== 'string') {
    return email;
  }
  return email.trim().toLowerCase();
}

/**
 * class-transformer decorator that trims and lowercases string email fields
 * when DTOs are transformed by NestJS's ValidationPipe.
 */
export function NormalizeEmail(): PropertyDecorator {
  return Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? normalizeEmail(value) : value,
  );
}

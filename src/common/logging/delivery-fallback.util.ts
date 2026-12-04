import { Logger, ServiceUnavailableException } from '@nestjs/common';

/**
 * Returns true only when OTP_CONSOLE_FALLBACK is explicitly set to 'true' (case-insensitive).
 * Defaults to false so sensitive codes, message bodies, and reset links are never
 * written to logs unless opted in.
 */
export function isOtpConsoleFallbackEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env['OTP_CONSOLE_FALLBACK']?.trim().toLowerCase() === 'true';
}

/**
 * Emits a startup warning if OTP_CONSOLE_FALLBACK is enabled in production.
 */
export function warnIfConsoleFallbackInProd(
  logger: Logger,
  serviceName: string,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (env['NODE_ENV'] === 'production' && isOtpConsoleFallbackEnabled(env)) {
    logger.warn(
      `[SECURITY WARNING] OTP_CONSOLE_FALLBACK=true in production (${serviceName}) — plaintext OTPs, message bodies, and reset links will be written to console logs.`,
    );
  }
}

/**
 * Masks a phone number (retaining only the last 3 digits, e.g. "***001")
 * or an email address (e.g. "u***@example.com").
 */
export function maskRecipient(recipient: string): string {
  const trimmed = recipient.trim();
  if (trimmed.includes('@')) {
    const [local, domain] = trimmed.split('@');
    if (!local || !domain) return '***@***';
    const firstChar = local[0];
    return `${firstChar}***@${domain}`;
  }
  const digits = trimmed.replace(/\D/g, '');
  const last3 = (digits || trimmed).slice(-3);
  return `***${last3}`;
}

export interface DeliveryFallbackOptions {
  logger: Logger;
  mode: 'stub' | 'fallback';
  channel: 'OTP' | 'SMS' | 'WHATSAPP' | 'MAIL';
  flowLabel: string;
  recipient: string;
  /** Raw sensitive detail (code, message body, subject/reset link) — ONLY logged when OTP_CONSOLE_FALLBACK=true */
  sensitiveDetail: string;
  env?: NodeJS.ProcessEnv;
}

/**
 * Shared helper for stub and error-fallback paths across SmsService,
 * WhatsappService, and MailService (SEC-03).
 *
 * Rules:
 * 1. If mode === 'stub' and NODE_ENV === 'production' and OTP_CONSOLE_FALLBACK is false:
 *    throws ServiceUnavailableException instead of silently stubbing.
 * 2. When OTP_CONSOLE_FALLBACK is true:
 *    logs the full sensitive detail (code, message body, or reset link).
 * 3. When OTP_CONSOLE_FALLBACK is false:
 *    logs ONLY the flow label, masked recipient, and that delivery is stubbed or failed.
 */
export function handleDeliveryFallback(options: DeliveryFallbackOptions): void {
  const {
    logger,
    mode,
    channel,
    flowLabel,
    recipient,
    sensitiveDetail,
    env = process.env,
  } = options;

  const isProd = env['NODE_ENV'] === 'production';
  const fallbackEnabled = isOtpConsoleFallbackEnabled(env);
  const tagPrefix =
    channel === 'OTP'
      ? `OTP ${mode.toUpperCase()} - ${flowLabel}`
      : `${channel} ${mode.toUpperCase()} - ${flowLabel}`;

  if (mode === 'stub' && isProd && !fallbackEnabled) {
    throw new ServiceUnavailableException(
      `${channel} delivery provider is not configured.`,
    );
  }

  if (fallbackEnabled) {
    const line = `[${tagPrefix}] To: ${recipient} | ${sensitiveDetail}`;
    if (mode === 'stub') {
      logger.log(line);
    } else {
      logger.warn(line);
    }
    return;
  }

  const masked = maskRecipient(recipient);
  const statusText =
    mode === 'stub' ? 'delivery is stubbed' : 'delivery failed';
  const redactedLine = `[${tagPrefix}] To: ${masked} | (${statusText}; sensitive content redacted)`;
  if (mode === 'stub') {
    logger.log(redactedLine);
  } else {
    logger.warn(redactedLine);
  }
}

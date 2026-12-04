import { Injectable, Logger, Optional } from '@nestjs/common';
import {
  handleDeliveryFallback,
  maskRecipient,
  warnIfConsoleFallbackInProd,
} from '../common/logging/delivery-fallback.util';
import { WhatsappService } from './whatsapp.service';

interface AtSmsClient {
  send: (opts: {
    to: string[];
    message: string;
    from?: string;
  }) => Promise<unknown>;
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
const AfricasTalking = require('africastalking') as (opts: {
  apiKey: string;
  username: string;
}) => { SMS: AtSmsClient };

export interface SendOtpOptions {
  phone: string;
  code: string;
  flow: 'signup' | 'login' | 'password-reset' | (string & {});
  expiresInMinutes?: number;
  channel?: 'sms' | 'whatsapp';
}

/**
 * Checks whether Africa's Talking credentials are valid and configured,
 * rather than missing or using placeholder values (e.g. "not-set-yet", "dev").
 */
export function isAfricasTalkingConfigured(): boolean {
  const apiKey = process.env['AT_API_KEY']?.trim();
  const username = process.env['AT_USERNAME']?.trim();

  if (!apiKey || !username) {
    return false;
  }

  const lowerKey = apiKey.toLowerCase();
  const lowerUser = username.toLowerCase();

  const isPlaceholderKey =
    lowerKey === 'dev' ||
    lowerKey === 'not-set-yet' ||
    lowerKey === 'sandbox' || // 'sandbox' is an AT username, not a valid API key
    lowerKey.startsWith('your-') ||
    lowerKey.includes('placeholder') ||
    lowerKey.includes('replace') ||
    lowerKey.length < 10 || // AT API keys are 64-character hex strings
    /^[xX_ -]+$/.test(lowerKey); // matches dummy "xxxx..." placeholders

  const isPlaceholderUser =
    lowerUser === 'not-set-yet' ||
    lowerUser.startsWith('your-') ||
    lowerUser.includes('placeholder') ||
    lowerUser.includes('replace');

  return !isPlaceholderKey && !isPlaceholderUser;
}

/**
 * SmsService — SMS delivery and shared OTP dispatch via Africa's Talking.
 *
 * Uses shared SEC-03 fallback helper for stub and delivery-error paths.
 */
@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name);

  private readonly sms: AtSmsClient | null;
  private readonly senderId?: string;
  private isConfigured: boolean;

  constructor(@Optional() private readonly whatsapp?: WhatsappService) {
    this.isConfigured = isAfricasTalkingConfigured();
    this.senderId = process.env['AT_SENDER_ID'];

    warnIfConsoleFallbackInProd(this.logger, SmsService.name);

    if (!this.isConfigured) {
      this.sms = null;
      this.logger.warn(
        "Africa's Talking credentials not configured or placeholder detected — SMS delivery is in stub mode.",
      );
    } else {
      try {
        const apiKey = process.env['AT_API_KEY']!.trim();
        const username = process.env['AT_USERNAME']!.trim();
        const at = AfricasTalking({ apiKey, username });
        this.sms = at.SMS;
      } catch (error) {
        this.sms = null;
        this.isConfigured = false;
        this.logger.error(
          `Failed to initialize Africa's Talking SDK: ${(error as Error)?.message}. Falling back to stub mode.`,
        );
      }
    }
  }

  /**
   * Single shared method for OTP dispatch across ALL flows (signup, login, password-reset).
   */
  async sendOtp(options: SendOtpOptions): Promise<void> {
    const {
      phone,
      code,
      flow,
      expiresInMinutes = 10,
      channel = 'sms',
    } = options;
    const flowLabel = flow.toUpperCase();
    const message =
      flow === 'password-reset'
        ? `Your Moani password reset code is: ${code}. It expires in ${expiresInMinutes} minutes.`
        : `Your Moani verification code is: ${code}`;

    // 1. Check whether Africa's Talking credentials are configured before attempting API call
    if (!this.isConfigured) {
      handleDeliveryFallback({
        logger: this.logger,
        mode: 'stub',
        channel: 'OTP',
        flowLabel,
        recipient: phone,
        sensitiveDetail: `Code: ${code} | Message: ${message}`,
      });
      return;
    }

    // 2. Attempt real delivery via configured channel
    try {
      if (channel === 'whatsapp' && this.whatsapp) {
        try {
          await this.whatsapp.send(phone, message, flowLabel);
          this.logger.log(
            `[OTP SENT - ${flowLabel}] Delivered successfully to ${maskRecipient(phone)} via WhatsApp`,
          );
          return;
        } catch (whatsappErr) {
          this.logger.warn(
            `[OTP WHATSAPP FAILED] Delivery to ${maskRecipient(phone)} failed (${(whatsappErr as Error)?.message}). Falling back to SMS.`,
          );
        }
      }

      await this.sms!.send({
        to: [phone],
        message,
        ...(this.senderId ? { from: this.senderId } : {}),
      });
      this.logger.log(
        `[OTP SENT - ${flowLabel}] Delivered successfully to ${maskRecipient(phone)} via SMS`,
      );
    } catch (err) {
      this.logger.error(
        `[OTP FAILED - ${flowLabel}] Africa's Talking API error sending to ${maskRecipient(phone)}: ${(err as Error)?.message}`,
        (err as Error)?.stack,
      );
      handleDeliveryFallback({
        logger: this.logger,
        mode: 'fallback',
        channel: 'OTP',
        flowLabel,
        recipient: phone,
        sensitiveDetail: `Code: ${code} | (Delivery failed, logged to console to prevent blocking flow)`,
      });
    }
  }

  /**
   * General SMS send method (e.g. notifications).
   */
  async send(
    phone: string,
    message: string,
    flow = 'NOTIFICATION',
  ): Promise<void> {
    const flowLabel = flow.toUpperCase();

    if (!this.isConfigured) {
      handleDeliveryFallback({
        logger: this.logger,
        mode: 'stub',
        channel: 'SMS',
        flowLabel,
        recipient: phone,
        sensitiveDetail: `Message: ${message}`,
      });
      return;
    }

    try {
      await this.sms!.send({
        to: [phone],
        message,
        ...(this.senderId ? { from: this.senderId } : {}),
      });
    } catch (err) {
      this.logger.error(
        `Africa's Talking SMS delivery failed to ${maskRecipient(phone)}: ${(err as Error)?.message}`,
        (err as Error)?.stack,
      );
      handleDeliveryFallback({
        logger: this.logger,
        mode: 'fallback',
        channel: 'SMS',
        flowLabel,
        recipient: phone,
        sensitiveDetail: `Message: ${message}`,
      });
    }
  }
}

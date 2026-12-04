/* eslint-disable @typescript-eslint/no-unsafe-member-access */
/* eslint-disable prettier/prettier */
/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import { Injectable, Logger } from '@nestjs/common';
import {
  handleDeliveryFallback,
  maskRecipient,
  warnIfConsoleFallbackInProd,
} from '../common/logging/delivery-fallback.util';
import { isAfricasTalkingConfigured } from './sms.service';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const AfricasTalking = require('africastalking') as (opts: {
  apiKey: string;
  username: string;
}) => { WHATSAPP: any };

export function isAtWhatsappConfigured(): boolean {
  if (!isAfricasTalkingConfigured()) return false;
  const from = process.env['AT_WHATSAPP_NUMBER']?.trim();
  if (!from) return false;
  const lowerFrom = from.toLowerCase();
  return (
    lowerFrom !== 'not-set-yet' &&
    !lowerFrom.startsWith('your-') &&
    !lowerFrom.includes('placeholder')
  );
}

/**
 * WhatsappService — WhatsApp message delivery via Africa's Talking.
 *
 * Uses shared SEC-03 fallback helper for stub and delivery-error paths.
 */
@Injectable()
export class WhatsappService {
  private readonly logger = new Logger(WhatsappService.name);

  private readonly whatsapp: any;
  private readonly from: string;
  private isConfigured: boolean;

  constructor() {
    this.isConfigured = isAtWhatsappConfigured();
    this.from = process.env['AT_WHATSAPP_NUMBER']?.trim() ?? '';

    warnIfConsoleFallbackInProd(this.logger, WhatsappService.name);

    if (!this.isConfigured) {
      this.whatsapp = null;
      this.logger.warn(
        "Africa's Talking WhatsApp credentials not configured or placeholder detected — WhatsApp delivery is in stub mode.",
      );
    } else {
      try {
        const apiKey = process.env['AT_API_KEY']!.trim();
        const username = process.env['AT_USERNAME']!.trim();
        const at = AfricasTalking({ apiKey, username });
        this.whatsapp = at.WHATSAPP;
      } catch (error) {
        this.whatsapp = null;
        this.isConfigured = false;
        this.logger.error(
          `Failed to initialize Africa's Talking WhatsApp SDK: ${(error as Error)?.message}. Falling back to stub mode.`,
        );
      }
    }
  }

  async send(
    phone: string,
    message: string,
    flow = 'WHATSAPP',
  ): Promise<void> {
    const flowLabel = flow.toUpperCase();

    if (!this.isConfigured) {
      handleDeliveryFallback({
        logger: this.logger,
        mode: 'stub',
        channel: 'WHATSAPP',
        flowLabel,
        recipient: phone,
        sensitiveDetail: `Message: ${message}`,
      });
      return;
    }

    try {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-call
      await this.whatsapp.sendMessage({
        waNumber: this.from,
        phoneNumber: phone,
        body: {
          message,
        },
      });
    } catch (err) {
      this.logger.error(
        `Africa's Talking WhatsApp delivery failed to ${maskRecipient(phone)}: ${(err as Error)?.message}`,
      );
      handleDeliveryFallback({
        logger: this.logger,
        mode: 'fallback',
        channel: 'WHATSAPP',
        flowLabel,
        recipient: phone,
        sensitiveDetail: `Message: ${message}`,
      });
      throw err;
    }
  }
}

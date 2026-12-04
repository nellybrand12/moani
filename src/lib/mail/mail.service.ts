import { Injectable, Logger } from '@nestjs/common';
import { Resend } from 'resend';
import {
  handleDeliveryFallback,
  maskRecipient,
  warnIfConsoleFallbackInProd,
} from '../../common/logging/delivery-fallback.util';

/**
 * MailService — email delivery via Resend.
 *
 * Uses shared SEC-03 fallback helper for stub and delivery-error paths.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly resend: Resend | null;
  private readonly from: string;
  private readonly isStub: boolean;

  constructor() {
    const apiKey = process.env['RESEND_API_KEY']?.trim();
    this.from = process.env['RESEND_FROM_EMAIL'] ?? 'noreply@moani.app';
    this.isStub =
      !apiKey || apiKey === 'dev' || apiKey.toLowerCase() === 'not-set-yet';

    warnIfConsoleFallbackInProd(this.logger, MailService.name);

    if (this.isStub) {
      this.resend = null;
      this.logger.warn(
        'RESEND_API_KEY not set — email delivery is in stub mode. Set it for real sends.',
      );
    } else {
      this.resend = new Resend(apiKey);
    }
  }

  /**
   * Send a plain-text + HTML email.
   *
   * @param to      Recipient address
   * @param subject Email subject line
   * @param text    Plain-text body (always include for accessibility / spam filters)
   * @param html    HTML body (optional; falls back to text wrapped in <p>)
   * @param flow    Optional flow label for logging (e.g. 'password-reset', 'email-verification')
   */
  async send(
    to: string,
    subject: string,
    text: string,
    html?: string,
    flow?: string,
  ): Promise<void> {
    const flowLabel = (
      flow ??
      (subject.toLowerCase().includes('reset')
        ? 'PASSWORD-RESET'
        : subject.toLowerCase().includes('verify')
          ? 'EMAIL-OTP'
          : 'EMAIL')
    ).toUpperCase();

    if (this.isStub) {
      handleDeliveryFallback({
        logger: this.logger,
        mode: 'stub',
        channel: 'MAIL',
        flowLabel,
        recipient: to,
        sensitiveDetail: `Subject: ${subject} | Body: ${text}`,
      });
      return;
    }

    try {
      const result = await this.resend!.emails.send({
        from: this.from,
        to,
        subject,
        text,
        html: html ?? `<p>${text}</p>`,
      });
      if (result && (result as { error?: { message?: string } }).error) {
        throw new Error(
          (result as { error?: { message?: string } }).error?.message ??
            'Resend API returned an error',
        );
      }
    } catch (err) {
      this.logger.error(
        `Resend email delivery failed to ${maskRecipient(to)}: ${(err as Error)?.message}`,
        (err as Error)?.stack,
      );
      handleDeliveryFallback({
        logger: this.logger,
        mode: 'fallback',
        channel: 'MAIL',
        flowLabel,
        recipient: to,
        sensitiveDetail: `Subject: ${subject} | Body: ${text}`,
      });
    }
  }
}

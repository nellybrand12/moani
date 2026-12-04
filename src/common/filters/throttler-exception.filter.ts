/* eslint-disable @typescript-eslint/no-unsafe-enum-comparison */
import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import type { Response } from 'express';

/**
 * ThrottlerExceptionFilter — converts ThrottlerException and custom 429
 * HttpExceptions into a clean 429 response with a `Retry-After` header.
 *
 * Mobile clients use the `retryAfter` field (seconds) to show a countdown.
 * This is distinct from the 409 returned by the OTP cooldown, which uses
 * `retryAfterSeconds` — see OtpService and PasswordResetService.
 *
 * Applied globally in main.ts via app.useGlobalFilters().
 */
@Catch(ThrottlerException, HttpException)
export class ThrottlerExceptionFilter implements ExceptionFilter {
  catch(exception: HttpException, host: ArgumentsHost): void {
    const status = exception.getStatus();
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();

    if (status !== HttpStatus.TOO_MANY_REQUESTS) {
      const body = exception.getResponse();
      response
        .status(status)
        .json(
          typeof body === 'string'
            ? { statusCode: status, message: body }
            : body,
        );
      return;
    }

    const exceptionResponse = exception.getResponse() as
      | string
      | { retryAfter?: number; retryAfterSeconds?: number; message?: string };

    const customRetryAfter =
      typeof exceptionResponse === 'object' && exceptionResponse !== null
        ? (exceptionResponse.retryAfter ?? exceptionResponse.retryAfterSeconds)
        : undefined;

    const retryAfterSeconds =
      typeof customRetryAfter === 'number' && customRetryAfter > 0
        ? customRetryAfter
        : 60;

    const message =
      typeof exceptionResponse === 'object' &&
      exceptionResponse !== null &&
      typeof exceptionResponse.message === 'string' &&
      !(exception instanceof ThrottlerException)
        ? exceptionResponse.message
        : 'Too many requests. Please try again later.';

    response
      .status(HttpStatus.TOO_MANY_REQUESTS)
      .header('Retry-After', String(retryAfterSeconds))
      .json({
        statusCode: 429,
        message,
        retryAfter: retryAfterSeconds,
      });
  }
}

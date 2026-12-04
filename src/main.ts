import { ClassSerializerInterceptor, ValidationPipe } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { ThrottlerExceptionFilter } from './common/filters/throttler-exception.filter';

export interface SecurityOptions {
  nodeEnv?: string;
  publicBaseUrl?: string;
  corsOrigins?: string;
}

/**
 * Configures reverse-proxy trust, Helmet security headers (including HSTS),
 * production HTTP-to-HTTPS 308 redirection (SEC-02), and strict allowlist
 * CORS when CORS_ORIGINS is set (SEC-07).
 */
export function configureSecurity(
  app: NestExpressApplication,
  options: SecurityOptions = {},
): void {
  const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV;
  const rawBaseUrl = options.publicBaseUrl ?? process.env.PUBLIC_BASE_URL;
  const rawCorsOrigins = options.corsOrigins ?? process.env.CORS_ORIGINS;

  // Railway (and most PaaS) runs behind a reverse proxy.
  // Trust the first hop so req.ip and req.protocol reflect the real client
  // connection via X-Forwarded-For / X-Forwarded-Proto.
  app.set('trust proxy', 1);

  app.use(
    helmet({
      hsts: {
        maxAge: 31_536_000,
        includeSubDomains: true,
        preload: false,
      },
    }),
  );

  if (nodeEnv === 'production') {
    const trimmed = rawBaseUrl?.trim().replace(/\/+$/, '');
    if (!trimmed) {
      throw new Error(
        'PUBLIC_BASE_URL is required when NODE_ENV=production to build safe HTTPS redirect URLs',
      );
    }
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') {
      throw new Error('PUBLIC_BASE_URL must use https:// in production');
    }
    const baseOrigin = parsed.origin;

    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method === 'GET' && req.path === '/health') {
        next();
        return;
      }
      if (req.protocol !== 'https') {
        const path = req.originalUrl.startsWith('/')
          ? req.originalUrl
          : `/${req.originalUrl}`;
        res.redirect(308, `${baseOrigin}${path}`);
        return;
      }
      next();
    });
  }

  // SEC-07: Only enable CORS when CORS_ORIGINS is explicitly provided.
  // The mobile app does not use browser CORS; web clients (such as the
  // admin dashboard) must have their exact origin listed. Never allow '*'.
  const allowedOrigins = (rawCorsOrigins ?? '')
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter((origin) => origin.length > 0);

  if (allowedOrigins.length > 0) {
    if (allowedOrigins.includes('*')) {
      throw new Error(
        'CORS_ORIGINS must not contain a wildcard ("*") when credentials are enabled',
      );
    }

    const allowlist = new Set(allowedOrigins);
    app.enableCors({
      origin: (
        requestOrigin: string | undefined,
        callback: (err: Error | null, origin?: boolean | string) => void,
      ) => {
        if (!requestOrigin) {
          callback(null, false);
          return;
        }
        const normalized = requestOrigin.trim().replace(/\/+$/, '');
        if (allowlist.has(normalized)) {
          callback(null, requestOrigin);
          return;
        }
        callback(null, false);
      },
      credentials: true,
    });
  }
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  configureSecurity(app);

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.useGlobalInterceptors(new ClassSerializerInterceptor(app.get(Reflector)));

  // Return clean 429 responses with Retry-After header for throttled requests.
  app.useGlobalFilters(new ThrottlerExceptionFilter());

  const port = process.env.PORT ?? 3000;
  await app.listen(port, '0.0.0.0');
}

if (require.main === module) {
  bootstrap().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}

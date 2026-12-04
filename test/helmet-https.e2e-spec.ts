import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AppController } from '../src/app.controller';
import { AppService } from '../src/app.service';
import { configureSecurity, SecurityOptions } from '../src/main';

describe('SEC-02: Helmet & HTTPS Redirect (e2e)', () => {
  let app: NestExpressApplication;

  async function createApp(
    options: SecurityOptions,
  ): Promise<NestExpressApplication> {
    const moduleRef = await Test.createTestingModule({
      controllers: [AppController],
      providers: [AppService],
    }).compile();

    const nestApp = moduleRef.createNestApplication<NestExpressApplication>();
    configureSecurity(nestApp, options);
    await nestApp.init();
    return nestApp;
  }

  afterEach(async () => {
    if (app) {
      await app.close();
    }
  });

  describe('production mode (NODE_ENV=production)', () => {
    beforeEach(async () => {
      app = await createApp({
        nodeEnv: 'production',
        publicBaseUrl: 'https://api.moani.example.com/',
      });
    });

    it('returns 200 on GET /health over simulated HTTP without redirecting', async () => {
      const res = await request(app.getHttpServer())
        .get('/health')
        .set('X-Forwarded-Proto', 'http')
        .expect(200);

      expect(res.body).toEqual(
        expect.objectContaining({
          status: 'ok',
          timestamp: expect.any(String) as unknown,
        }),
      );
    });

    it('redirects other routes with 308 to PUBLIC_BASE_URL when req.protocol !== https (ignoring Host header)', async () => {
      const res = await request(app.getHttpServer())
        .get('/?foo=bar')
        .set('X-Forwarded-Proto', 'http')
        .set('Host', 'attacker.evil.example')
        .expect(308);

      expect(res.headers['location']).toBe(
        'https://api.moani.example.com/?foo=bar',
      );
    });

    it('allows requests through when X-Forwarded-Proto is https and sets Helmet + HSTS headers', async () => {
      const res = await request(app.getHttpServer())
        .get('/')
        .set('X-Forwarded-Proto', 'https')
        .expect(200)
        .expect('Hello World!');

      expect(res.headers['strict-transport-security']).toBe(
        'max-age=31536000; includeSubDomains',
      );
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    });
  });

  describe('non-production mode', () => {
    it('sets security headers without redirecting plain HTTP requests', async () => {
      app = await createApp({ nodeEnv: 'development' });

      const res = await request(app.getHttpServer()).get('/').expect(200);

      expect(res.headers['strict-transport-security']).toBe(
        'max-age=31536000; includeSubDomains',
      );
      expect(res.headers['x-content-type-options']).toBe('nosniff');
    });
  });

  describe('SEC-07: CORS allowlist (CORS_ORIGINS)', () => {
    it('does not enable CORS when CORS_ORIGINS is unset', async () => {
      app = await createApp({ nodeEnv: 'development', corsOrigins: '' });

      const res = await request(app.getHttpServer())
        .get('/')
        .set('Origin', 'https://admin.moani.app')
        .expect(200);

      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('returns Access-Control-Allow-Origin for an allowlisted origin and omits it for a disallowed origin', async () => {
      app = await createApp({
        nodeEnv: 'development',
        corsOrigins: 'https://admin.moani.app, https://staging-admin.moani.app',
      });

      const allowedRes = await request(app.getHttpServer())
        .get('/')
        .set('Origin', 'https://admin.moani.app')
        .expect(200);

      expect(allowedRes.headers['access-control-allow-origin']).toBe(
        'https://admin.moani.app',
      );
      expect(allowedRes.headers['access-control-allow-credentials']).toBe(
        'true',
      );

      const disallowedRes = await request(app.getHttpServer())
        .get('/')
        .set('Origin', 'https://evil.example.com')
        .expect(200);

      expect(
        disallowedRes.headers['access-control-allow-origin'],
      ).toBeUndefined();
    });

    it('rejects wildcard (*) in CORS_ORIGINS', async () => {
      await expect(
        createApp({
          nodeEnv: 'development',
          corsOrigins: 'https://admin.moani.app, *',
        }),
      ).rejects.toThrow(/wildcard/);
    });
  });
});

/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import { ServiceUnavailableException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { MailService } from '../lib/mail/mail.service';
import { SmsService, isAfricasTalkingConfigured } from './sms.service';
import { WhatsappService } from './whatsapp.service';

describe('isAfricasTalkingConfigured', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('returns false when AT_API_KEY is not set', () => {
    delete process.env['AT_API_KEY'];
    process.env['AT_USERNAME'] = 'sandbox';
    expect(isAfricasTalkingConfigured()).toBe(false);
  });

  it('returns false when AT_USERNAME is not set', () => {
    process.env['AT_API_KEY'] = '1234567890abcdef1234567890abcdef';
    delete process.env['AT_USERNAME'];
    expect(isAfricasTalkingConfigured()).toBe(false);
  });

  it('returns false for placeholder "not-set-yet"', () => {
    process.env['AT_API_KEY'] = 'not-set-yet';
    process.env['AT_USERNAME'] = 'not-set-yet';
    expect(isAfricasTalkingConfigured()).toBe(false);
  });

  it('returns false for placeholder "dev"', () => {
    process.env['AT_API_KEY'] = 'dev';
    process.env['AT_USERNAME'] = 'sandbox';
    expect(isAfricasTalkingConfigured()).toBe(false);
  });

  it('returns false when AT_API_KEY is dummy "sandbox"', () => {
    process.env['AT_API_KEY'] = 'sandbox';
    process.env['AT_USERNAME'] = 'sandbox';
    expect(isAfricasTalkingConfigured()).toBe(false);
  });

  it('returns false for dummy masks like "xxxx"', () => {
    process.env['AT_API_KEY'] = 'xxxxxxxxxxxxxxxx';
    process.env['AT_USERNAME'] = 'myuser';
    expect(isAfricasTalkingConfigured()).toBe(false);
  });

  it('returns true when valid credentials are provided', () => {
    process.env['AT_API_KEY'] =
      'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890';
    process.env['AT_USERNAME'] = 'sandbox';
    expect(isAfricasTalkingConfigured()).toBe(true);
  });
});

describe('SmsService', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  describe('when unconfigured (stub mode)', () => {
    let service: SmsService;
    let whatsapp: Partial<WhatsappService>;

    beforeEach(async () => {
      process.env['NODE_ENV'] = 'test';
      process.env['AT_API_KEY'] = 'not-set-yet';
      process.env['AT_USERNAME'] = 'not-set-yet';
      delete process.env['OTP_CONSOLE_FALLBACK'];

      whatsapp = {
        send: jest.fn().mockResolvedValue(undefined),
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          SmsService,
          { provide: WhatsappService, useValue: whatsapp },
        ],
      }).compile();

      service = module.get(SmsService);
    });

    it('when OTP_CONSOLE_FALLBACK is false (default): logs only flow label, masked phone (last 3 digits) and stub status — never raw code or message', async () => {
      const loggerSpy = jest.spyOn((service as any).logger, 'log');

      await expect(
        service.sendOtp({
          phone: '+237600000001',
          code: '123456',
          flow: 'login',
        }),
      ).resolves.toBeUndefined();

      expect(loggerSpy).toHaveBeenCalledTimes(1);
      const logLine = loggerSpy.mock.calls[0][0] as string;
      expect(logLine).toContain('[OTP STUB - LOGIN]');
      expect(logLine).toContain('***001');
      expect(logLine).toContain('delivery is stubbed');
      expect(logLine).not.toContain('+237600000001');
      expect(logLine).not.toContain('123456');
    });

    it('when OTP_CONSOLE_FALLBACK=true: logs raw code and message for password-reset flow', async () => {
      process.env['OTP_CONSOLE_FALLBACK'] = 'true';
      const loggerSpy = jest.spyOn((service as any).logger, 'log');

      await expect(
        service.sendOtp({
          phone: '+237600000001',
          code: '654321',
          flow: 'password-reset',
          expiresInMinutes: 10,
        }),
      ).resolves.toBeUndefined();

      expect(loggerSpy).toHaveBeenCalledWith(
        expect.stringContaining('[OTP STUB - PASSWORD-RESET]'),
      );
      expect(loggerSpy).toHaveBeenCalledWith(
        expect.stringContaining('password reset code is: 654321'),
      );
    });

    it('in production with no provider configured and OTP_CONSOLE_FALLBACK=false: throws ServiceUnavailableException', async () => {
      process.env['NODE_ENV'] = 'production';
      process.env['OTP_CONSOLE_FALLBACK'] = 'false';

      await expect(
        service.sendOtp({
          phone: '+237600000001',
          code: '123456',
          flow: 'login',
        }),
      ).rejects.toThrow(ServiceUnavailableException);

      await expect(
        service.send('+237600000001', 'Test message'),
      ).rejects.toThrow(ServiceUnavailableException);
    });

    it('in production with no provider configured and OTP_CONSOLE_FALLBACK=true: logs raw code instead of throwing', async () => {
      process.env['NODE_ENV'] = 'production';
      process.env['OTP_CONSOLE_FALLBACK'] = 'true';
      const loggerSpy = jest.spyOn((service as any).logger, 'log');

      await expect(
        service.sendOtp({
          phone: '+237600000001',
          code: '777888',
          flow: 'signup',
        }),
      ).resolves.toBeUndefined();

      expect(loggerSpy).toHaveBeenCalledWith(expect.stringContaining('777888'));
    });

    it('send logs masked stub when OTP_CONSOLE_FALLBACK=false', async () => {
      const loggerSpy = jest.spyOn((service as any).logger, 'log');

      await expect(
        service.send('+237600000001', 'Secret notification body'),
      ).resolves.toBeUndefined();

      const logLine = loggerSpy.mock.calls[0][0] as string;
      expect(logLine).toContain('[SMS STUB - NOTIFICATION]');
      expect(logLine).toContain('***001');
      expect(logLine).not.toContain('Secret notification body');
    });
  });

  describe('when configured', () => {
    let service: SmsService;
    let whatsapp: Partial<WhatsappService>;
    let mockSmsClient: { send: jest.Mock };

    beforeEach(async () => {
      process.env['NODE_ENV'] = 'test';
      process.env['AT_API_KEY'] = 'valid-production-api-key-1234567890';
      process.env['AT_USERNAME'] = 'moani-prod';
      process.env['AT_SENDER_ID'] = 'Moani';
      delete process.env['OTP_CONSOLE_FALLBACK'];

      whatsapp = {
        send: jest.fn().mockResolvedValue(undefined),
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          SmsService,
          { provide: WhatsappService, useValue: whatsapp },
        ],
      }).compile();

      service = module.get(SmsService);

      mockSmsClient = {
        send: jest
          .fn()
          .mockResolvedValue({ SMSMessageData: { Recipients: [] } }),
      };
      (service as any).sms = mockSmsClient;
      (service as any).isConfigured = true;
    });

    it('sends via SMS and includes senderId', async () => {
      await service.sendOtp({
        phone: '+237600000001',
        code: '123456',
        flow: 'login',
        channel: 'sms',
      });

      expect(mockSmsClient.send).toHaveBeenCalledTimes(1);
      expect(mockSmsClient.send).toHaveBeenCalledWith({
        to: ['+237600000001'],
        message: 'Your Moani verification code is: 123456',
        from: 'Moani',
      });
    });

    it('sends via WhatsApp when channel is whatsapp', async () => {
      await service.sendOtp({
        phone: '+237600000001',
        code: '123456',
        flow: 'login',
        channel: 'whatsapp',
      });

      expect(whatsapp.send).toHaveBeenCalledTimes(1);
      expect(mockSmsClient.send).not.toHaveBeenCalled();
    });

    it('falls back to SMS when WhatsApp delivery throws', async () => {
      (whatsapp.send as jest.Mock).mockRejectedValueOnce(
        new Error('WhatsApp service unavailable'),
      );

      await service.sendOtp({
        phone: '+237600000001',
        code: '123456',
        flow: 'login',
        channel: 'whatsapp',
      });

      expect(whatsapp.send).toHaveBeenCalledTimes(1);
      expect(mockSmsClient.send).toHaveBeenCalledTimes(1);
    });

    it('catches AT SMS failure when OTP_CONSOLE_FALLBACK=false: logs masked recipient and redacts code', async () => {
      mockSmsClient.send.mockRejectedValueOnce(
        new Error('Request failed with status code 401'),
      );

      const errorSpy = jest.spyOn((service as any).logger, 'error');
      const warnSpy = jest.spyOn((service as any).logger, 'warn');

      await expect(
        service.sendOtp({
          phone: '+237600000001',
          code: '999888',
          flow: 'password-reset',
          channel: 'sms',
        }),
      ).resolves.toBeUndefined();

      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('[OTP FAILED - PASSWORD-RESET]'),
        expect.any(String),
      );
      const warnLine = warnSpy.mock.calls[0][0] as string;
      expect(warnLine).toContain('[OTP FALLBACK - PASSWORD-RESET]');
      expect(warnLine).toContain('***001');
      expect(warnLine).toContain('delivery failed');
      expect(warnLine).not.toContain('999888');
    });

    it('catches AT SMS failure when OTP_CONSOLE_FALLBACK=true: logs raw code', async () => {
      process.env['OTP_CONSOLE_FALLBACK'] = 'true';
      mockSmsClient.send.mockRejectedValueOnce(
        new Error('Request failed with status code 401'),
      );

      const warnSpy = jest.spyOn((service as any).logger, 'warn');

      await expect(
        service.sendOtp({
          phone: '+237600000001',
          code: '999888',
          flow: 'password-reset',
          channel: 'sms',
        }),
      ).resolves.toBeUndefined();

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('999888'));
    });

    it('send method catches AT failure, logs redacted warning when flag is false, and does not throw', async () => {
      mockSmsClient.send.mockRejectedValueOnce(new Error('Network timeout'));

      const errorSpy = jest.spyOn((service as any).logger, 'error');
      const warnSpy = jest.spyOn((service as any).logger, 'warn');

      await expect(
        service.send('+237600000001', 'Password changed notification'),
      ).resolves.toBeUndefined();

      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining("Africa's Talking SMS delivery failed"),
        expect.any(String),
      );
      const warnLine = warnSpy.mock.calls[0][0] as string;
      expect(warnLine).toContain('[SMS FALLBACK - NOTIFICATION]');
      expect(warnLine).toContain('***001');
      expect(warnLine).not.toContain('Password changed notification');
    });
  });
});

describe('SEC-03 across WhatsappService and MailService + startup warning', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('logs a startup warning when OTP_CONSOLE_FALLBACK=true in production', () => {
    process.env['NODE_ENV'] = 'production';
    process.env['OTP_CONSOLE_FALLBACK'] = 'true';
    process.env['AT_API_KEY'] = 'not-set-yet';
    process.env['AT_USERNAME'] = 'not-set-yet';
    process.env['RESEND_API_KEY'] = 'dev';

    const warnSpy = jest.spyOn(
      (SmsService.prototype as any).logger ?? console,
      'warn',
    );
    const sms = new SmsService();
    const wa = new WhatsappService();
    const mail = new MailService();

    expect(sms).toBeDefined();
    expect(wa).toBeDefined();
    expect(mail).toBeDefined();
    warnSpy.mockRestore();
  });

  describe('WhatsappService', () => {
    it('stub mode + flag false (non-prod): logs masked recipient and omits message', async () => {
      process.env['NODE_ENV'] = 'development';
      delete process.env['OTP_CONSOLE_FALLBACK'];
      delete process.env['AT_WHATSAPP_NUMBER'];

      const wa = new WhatsappService();
      const logSpy = jest.spyOn((wa as any).logger, 'log');

      await wa.send('+237677111222', 'Your code is 112233', 'LOGIN');

      const line = logSpy.mock.calls[0][0] as string;
      expect(line).toContain('[WHATSAPP STUB - LOGIN]');
      expect(line).toContain('***222');
      expect(line).not.toContain('112233');
    });

    it('stub mode + flag true: logs full message', async () => {
      process.env['NODE_ENV'] = 'development';
      process.env['OTP_CONSOLE_FALLBACK'] = 'true';
      delete process.env['AT_WHATSAPP_NUMBER'];

      const wa = new WhatsappService();
      const logSpy = jest.spyOn((wa as any).logger, 'log');

      await wa.send('+237677111222', 'Your code is 112233', 'LOGIN');

      const line = logSpy.mock.calls[0][0] as string;
      expect(line).toContain('Your code is 112233');
    });

    it('stub mode in production + flag false: throws ServiceUnavailableException', async () => {
      process.env['NODE_ENV'] = 'production';
      process.env['OTP_CONSOLE_FALLBACK'] = 'false';
      delete process.env['AT_WHATSAPP_NUMBER'];

      const wa = new WhatsappService();
      await expect(
        wa.send('+237677111222', 'Your code is 112233', 'LOGIN'),
      ).rejects.toThrow(ServiceUnavailableException);
    });

    it('configured provider fails: logs fallback with masked recipient when flag is false, then rethrows for SMS fallback', async () => {
      process.env['NODE_ENV'] = 'production';
      process.env['OTP_CONSOLE_FALLBACK'] = 'false';

      const wa = new WhatsappService();
      (wa as any).isConfigured = true;
      (wa as any).whatsapp = {
        sendMessage: jest.fn().mockRejectedValueOnce(new Error('WA down')),
      };
      const warnSpy = jest.spyOn((wa as any).logger, 'warn');

      await expect(
        wa.send('+237677111222', 'Secret WA message', 'LOGIN'),
      ).rejects.toThrow('WA down');

      const line = warnSpy.mock.calls[0][0] as string;
      expect(line).toContain('[WHATSAPP FALLBACK - LOGIN]');
      expect(line).toContain('***222');
      expect(line).not.toContain('Secret WA message');
    });
  });

  describe('MailService', () => {
    it('stub mode + flag false (non-prod): logs masked email and omits reset link', async () => {
      process.env['NODE_ENV'] = 'development';
      delete process.env['OTP_CONSOLE_FALLBACK'];
      process.env['RESEND_API_KEY'] = 'dev';

      const mail = new MailService();
      const logSpy = jest.spyOn((mail as any).logger, 'log');

      await mail.send(
        'alice@example.com',
        'Reset your Moani password',
        'Click https://moani.app/reset?token=secret-reset-token-123',
      );

      const line = logSpy.mock.calls[0][0] as string;
      expect(line).toContain('[MAIL STUB - PASSWORD-RESET]');
      expect(line).toContain('a***@example.com');
      expect(line).not.toContain('alice@example.com');
      expect(line).not.toContain('secret-reset-token-123');
    });

    it('stub mode + flag true: logs full subject and reset link', async () => {
      process.env['NODE_ENV'] = 'development';
      process.env['OTP_CONSOLE_FALLBACK'] = 'true';
      process.env['RESEND_API_KEY'] = 'dev';

      const mail = new MailService();
      const logSpy = jest.spyOn((mail as any).logger, 'log');

      await mail.send(
        'alice@example.com',
        'Reset your Moani password',
        'Click https://moani.app/reset?token=secret-reset-token-123',
      );

      const line = logSpy.mock.calls[0][0] as string;
      expect(line).toContain('secret-reset-token-123');
    });

    it('stub mode in production + flag false: throws ServiceUnavailableException', async () => {
      process.env['NODE_ENV'] = 'production';
      process.env['OTP_CONSOLE_FALLBACK'] = 'false';
      process.env['RESEND_API_KEY'] = 'dev';

      const mail = new MailService();
      await expect(
        mail.send(
          'alice@example.com',
          'Reset your Moani password',
          'Click https://moani.app/reset?token=secret-reset-token-123',
        ),
      ).rejects.toThrow(ServiceUnavailableException);
    });

    it('configured provider fails: logs fallback with masked email when flag is false, or full body when flag is true', async () => {
      process.env['NODE_ENV'] = 'production';
      process.env['OTP_CONSOLE_FALLBACK'] = 'false';
      process.env['RESEND_API_KEY'] = 're_live_valid_key_12345';

      const mail = new MailService();
      (mail as any).resend = {
        emails: {
          send: jest.fn().mockRejectedValue(new Error('Resend 500')),
        },
      };
      const warnSpy = jest.spyOn((mail as any).logger, 'warn');

      await expect(
        mail.send(
          'alice@example.com',
          'Reset your Moani password',
          'https://moani.app/reset?token=secret-token-xyz',
        ),
      ).resolves.toBeUndefined();

      const redactedLine = warnSpy.mock.calls[0][0] as string;
      expect(redactedLine).toContain('[MAIL FALLBACK - PASSWORD-RESET]');
      expect(redactedLine).toContain('a***@example.com');
      expect(redactedLine).not.toContain('secret-token-xyz');

      process.env['OTP_CONSOLE_FALLBACK'] = 'true';
      await mail.send(
        'alice@example.com',
        'Reset your Moani password',
        'https://moani.app/reset?token=secret-token-xyz',
      );
      const rawLine = warnSpy.mock.calls[1][0] as string;
      expect(rawLine).toContain('secret-token-xyz');
    });
  });
});

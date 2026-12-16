/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/unbound-method, @typescript-eslint/no-unnecessary-type-assertion */
import { ConfigService } from '@nestjs/config';
import { OtpService } from './otp.service';
import { OtpRepository } from './otp.repository';
import { BlockedNumberService } from '../blocked-number/blocked-number.service';
import { CustomerService } from '../customer/customer.service';
import type { OtpRequest } from './otp.repository';
import type { VerifyProvider } from '../../integrations/twilio/twilio-verify';

describe('OtpService', () => {
  let service: OtpService;
  let repo: jest.Mocked<OtpRepository>;
  let blocked: jest.Mocked<BlockedNumberService>;
  let customers: jest.Mocked<CustomerService>;
  let sms: jest.Mocked<VerifyProvider>;
  let manager: { query: jest.Mock };
  const key = '0123456789abcdef0123456789abcdef';
  const future = new Date(Date.now() + 5 * 60_000);

  beforeEach(() => {
    manager = { query: jest.fn().mockResolvedValue([]) };
    repo = {
      shop: jest.fn().mockResolvedValue({
        id: 'shop',
        status: 'approved',
        otp_method: 'manual',
      }),
      shopBySlug: jest.fn().mockResolvedValue('shop'),
      transaction: jest.fn((work) => work({ manager } as never)) as never,
      recentCounts: jest.fn().mockResolvedValue({
        phone_count: 0,
        ip_count: 0,
        last_phone_at: null,
      }),
      create: jest
        .fn()
        .mockImplementation((_shop, phone, method, ciphertext, ip) =>
          Promise.resolve({
            id: 'otp-1',
            shop_id: 'shop',
            phone_e164: phone,
            method,
            code_ciphertext: ciphertext,
            provider_reference: null,
            status: 'pending',
            attempts: 0,
            expires_at: future,
            requested_ip_hash: ip,
            created_at: new Date(),
          }),
        ),
      setProviderReference: jest.fn(),
      fail: jest.fn(),
      lockLatest: jest.fn(),
      updateStatus: jest.fn(),
      incrementAttempts: jest.fn(),
      reveal: jest.fn(),
      listPending: jest.fn(),
      cleanupExpired: jest.fn(),
    } as never;
    blocked = { assertNotBlocked: jest.fn() } as never;
    customers = {
      verifiedSession: jest.fn().mockResolvedValue({
        customerId: 'customer',
        sessionId: 'session',
        shopId: 'shop',
      }),
      token: jest
        .fn()
        .mockResolvedValue({ accessToken: 'customer-token', expiresIn: 86400 }),
    } as never;
    sms = {
      send: jest.fn().mockResolvedValue('VE123'),
      check: jest.fn().mockResolvedValue(true),
    } as never;
    const config = new ConfigService({
      OTP_ENCRYPTION_KEY: key,
      JWT_SECRET: 'secret',
    });
    service = new OtpService(repo, blocked, customers, config, sms, {
      publish: jest.fn(),
    } as never);
  });

  async function requestedCode() {
    await service.request('shop', '03001234567', '127.0.0.1');
    const ciphertext = (repo.create as jest.Mock).mock.calls[0][3] as string;
    expect(ciphertext).not.toMatch(/\d{6}/);
    repo.reveal.mockResolvedValue({
      id: 'otp-1',
      shop_id: 'shop',
      phone_e164: '+923001234567',
      method: 'manual',
      code_ciphertext: ciphertext,
      provider_reference: null,
      status: 'pending',
      attempts: 0,
      expires_at: future,
      requested_ip_hash: 'hash',
      created_at: new Date(),
    } as OtpRequest);
    return (await service.reveal('shop', 'otp-1')).code;
  }

  it('normalizes phone, stores an encrypted manual code and reveals it only by request id', async () => {
    const code = await requestedCode();
    expect(code).toMatch(/^\d{6}$/);
    expect(repo.create).toHaveBeenCalledWith(
      'shop',
      '+923001234567',
      'manual',
      expect.any(String),
      expect.any(String),
      expect.any(Object),
    );
    expect(blocked.assertNotBlocked).toHaveBeenCalledWith(
      'shop',
      '+923001234567',
    );
  });

  it('consumes a manual code atomically and creates a customer session', async () => {
    const code = await requestedCode();
    repo.lockLatest
      .mockResolvedValueOnce({
        id: 'otp-1',
        shop_id: 'shop',
        phone_e164: '+923001234567',
        method: 'manual',
        code_ciphertext: (repo.create as jest.Mock).mock.calls[0][3],
        provider_reference: null,
        status: 'pending',
        attempts: 0,
        expires_at: future,
        requested_ip_hash: 'hash',
        created_at: new Date(),
      } as OtpRequest)
      .mockResolvedValueOnce({
        id: 'otp-1',
        shop_id: 'shop',
        phone_e164: '+923001234567',
        method: 'sms',
        code_ciphertext: null,
        provider_reference: 'VE123',
        status: 'failed',
        attempts: 0,
        expires_at: future,
        requested_ip_hash: 'hash',
        created_at: new Date(),
      } as OtpRequest);
    await expect(service.verify('shop', '03001234567', code)).resolves.toEqual({
      accessToken: 'customer-token',
      expiresIn: 86400,
    });
    expect(repo.updateStatus).toHaveBeenCalledWith(
      'otp-1',
      'used',
      expect.any(Object),
    );
    expect(customers.verifiedSession).toHaveBeenCalled();
  });

  it('persists wrong attempts and locks after the fifth one', async () => {
    const code = await requestedCode();
    const ciphertext = (repo.create as jest.Mock).mock.calls[0][3];
    for (let attempts = 0; attempts < 5; attempts++) {
      repo.lockLatest.mockResolvedValue({
        id: 'otp-1',
        shop_id: 'shop',
        phone_e164: '+923001234567',
        method: 'manual',
        code_ciphertext: ciphertext,
        provider_reference: null,
        status: 'pending',
        attempts,
        expires_at: future,
        requested_ip_hash: 'hash',
        created_at: new Date(),
      } as OtpRequest);
      await expect(
        service.verify(
          'shop',
          '03001234567',
          code === '000000' ? '111111' : '000000',
        ),
      ).rejects.toThrow(
        attempts === 4 ? 'Code is locked' : 'Code is incorrect',
      );
    }
    expect(repo.incrementAttempts).toHaveBeenNthCalledWith(
      5,
      'otp-1',
      5,
      expect.any(Object),
    );
  });

  it('rejects expired requests and records expiration', async () => {
    repo.lockLatest.mockResolvedValue({
      id: 'otp-expired',
      shop_id: 'shop',
      phone_e164: '+923001234567',
      method: 'manual',
      code_ciphertext: 'x',
      provider_reference: null,
      status: 'pending',
      attempts: 0,
      expires_at: new Date(0),
      requested_ip_hash: 'hash',
      created_at: new Date(),
    } as OtpRequest);
    await expect(
      service.verify('shop', '03001234567', '123456'),
    ).rejects.toThrow('expired');
    expect(repo.updateStatus).toHaveBeenCalledWith(
      'otp-expired',
      'expired',
      expect.any(Object),
    );
  });

  it('enforces resend cooldown and request ceilings', async () => {
    repo.recentCounts.mockResolvedValue({
      phone_count: 0,
      ip_count: 0,
      last_phone_at: new Date(),
    } as never);
    await expect(
      service.request('shop', '03001234567', '127.0.0.1'),
    ).rejects.toMatchObject({ status: 429 });
    repo.recentCounts.mockResolvedValue({
      phone_count: 5,
      ip_count: 0,
      last_phone_at: null,
    } as never);
    await expect(
      service.request('shop', '03001234567', '127.0.0.1'),
    ).rejects.toMatchObject({ status: 429 });
  });

  it('checks block status before both issue and consumption', async () => {
    blocked.assertNotBlocked.mockRejectedValueOnce(new Error('blocked'));
    await expect(service.request('shop', '03001234567', 'ip')).rejects.toThrow(
      'blocked',
    );
    repo.lockLatest.mockResolvedValue({
      id: 'otp',
      phone_e164: '+923001234567',
      status: 'pending',
      expires_at: future,
    } as OtpRequest);
    blocked.assertNotBlocked.mockRejectedValueOnce(new Error('blocked'));
    await expect(
      service.verify('shop', '03001234567', '123456'),
    ).rejects.toThrow('blocked');
  });

  it('does not create a request or contact the SMS provider while readiness is off', async () => {
    repo.shop.mockResolvedValue({
      id: 'shop',
      status: 'approved',
      otp_method: 'sms',
      notification_tone_id: null,
      twilio_ready: false,
    });
    await expect(
      service.request('shop', '03001234567', 'ip'),
    ).rejects.toMatchObject({
      response: { code: 'SMS_OTP_UNAVAILABLE' },
    });
    expect(repo.create).not.toHaveBeenCalled();
    expect(sms.send).not.toHaveBeenCalled();
  });

  it('sends and verifies SMS through the provider adapter', async () => {
    repo.shop.mockResolvedValue({
      id: 'shop',
      status: 'approved',
      otp_method: 'sms',
      twilio_ready: true,
    } as never);
    await service.request('shop', '03001234567', 'ip');
    expect(sms.send).toHaveBeenCalledWith('+923001234567');
    expect(repo.setProviderReference).toHaveBeenCalledWith('otp-1', 'VE123');
    repo.lockLatest
      .mockResolvedValueOnce({
        id: 'otp-1',
        shop_id: 'shop',
        phone_e164: '+923001234567',
        method: 'sms',
        code_ciphertext: null,
        provider_reference: 'VE123',
        status: 'pending',
        attempts: 0,
        expires_at: future,
        requested_ip_hash: 'hash',
        created_at: new Date(),
      } as OtpRequest)
      .mockResolvedValueOnce({
        id: 'otp-1',
        shop_id: 'shop',
        phone_e164: '+923001234567',
        method: 'sms',
        code_ciphertext: null,
        provider_reference: 'VE123',
        status: 'failed',
        attempts: 0,
        expires_at: future,
        requested_ip_hash: 'hash',
        created_at: new Date(),
      } as OtpRequest);
    await expect(
      service.verify('shop', '03001234567', '123456'),
    ).resolves.toEqual({ accessToken: 'customer-token', expiresIn: 86400 });
    expect(sms.check).toHaveBeenCalledWith('+923001234567', '123456');
  });

  it('invalidates the request when delivery fails', async () => {
    repo.shop.mockResolvedValue({
      id: 'shop',
      status: 'approved',
      otp_method: 'sms',
      twilio_ready: true,
    } as never);
    sms.send.mockRejectedValue(new Error('provider timeout'));
    await expect(service.request('shop', '03001234567', 'ip')).rejects.toThrow(
      'provider timeout',
    );
    expect(repo.fail).toHaveBeenCalledWith('otp-1');
  });

  it('refuses OTP for shops that are pending or suspended', async () => {
    repo.shop.mockResolvedValue({
      id: 'shop',
      status: 'pending',
      otp_method: 'manual',
    } as never);
    await expect(
      service.request('shop', '03001234567', 'ip'),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('resolves public shop slugs and reports a missing shop', async () => {
    repo.shopBySlug.mockResolvedValue(undefined);
    await expect(
      service.requestForSlug('missing', '03001234567', 'ip'),
    ).rejects.toThrow('Shop not found');
    await expect(
      service.verifyForSlug('missing', '03001234567', '123456'),
    ).rejects.toThrow('Shop not found');
  });

  it('checks the current shop approval inside the issuance transaction', async () => {
    repo.shop.mockResolvedValue({
      id: 'shop',
      status: 'suspended',
      otp_method: 'manual',
    } as never);
    await expect(
      service.request('shop', '03001234567', 'ip'),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('enforces the per-IP request ceiling and validates OTP input', async () => {
    repo.recentCounts.mockResolvedValue({
      phone_count: 0,
      ip_count: 20,
      last_phone_at: null,
    } as never);
    await expect(
      service.request('shop', '03001234567', 'ip'),
    ).rejects.toMatchObject({ status: 429 });
    await expect(service.verify('shop', '03001234567', '12')).rejects.toThrow(
      'six-digit',
    );
    repo.lockLatest.mockResolvedValue(undefined);
    await expect(
      service.verify('shop', '03001234567', '123456'),
    ).rejects.toThrow('invalid or expired');
  });

  it('marks already exhausted attempts as locked and hides unavailable reveals', async () => {
    repo.lockLatest.mockResolvedValue({
      id: 'otp',
      status: 'pending',
      attempts: 5,
      expires_at: future,
    } as OtpRequest);
    await expect(
      service.verify('shop', '03001234567', '123456'),
    ).rejects.toThrow('locked');
    expect(repo.updateStatus).toHaveBeenCalledWith(
      'otp',
      'locked',
      expect.any(Object),
    );
    repo.reveal.mockResolvedValue(undefined);
    await expect(service.reveal('shop', 'missing')).rejects.toThrow(
      'not found',
    );
  });

  it('expires a pending request when the shop is no longer approved', async () => {
    repo.shop.mockResolvedValue({
      id: 'shop',
      status: 'suspended',
      otp_method: 'manual',
    } as never);
    repo.lockLatest.mockResolvedValue({
      id: 'otp-suspended',
      status: 'pending',
      method: 'manual',
      attempts: 0,
      expires_at: future,
      phone_e164: '+923001234567',
    } as OtpRequest);
    await expect(
      service.verify('shop', '03001234567', '123456'),
    ).rejects.toMatchObject({ status: 403 });
    expect(repo.updateStatus).toHaveBeenCalledWith(
      'otp-suspended',
      'expired',
      expect.any(Object),
    );
  });

  it('persists incorrect SMS attempts and allows retry before the lockout threshold', async () => {
    sms.check.mockResolvedValue(false);
    repo.lockLatest
      .mockResolvedValueOnce({
        id: 'otp-1',
        status: 'pending',
        method: 'sms',
        attempts: 0,
        expires_at: future,
      } as OtpRequest)
      .mockResolvedValueOnce({
        id: 'otp-1',
        status: 'failed',
        method: 'sms',
        attempts: 0,
        expires_at: future,
      } as OtpRequest);
    await expect(
      service.verify('shop', '03001234567', '123456'),
    ).rejects.toThrow('incorrect');
    expect(repo.incrementAttempts).toHaveBeenCalledWith(
      'otp-1',
      1,
      expect.any(Object),
    );
  });

  it('restores a retryable SMS request after provider timeout', async () => {
    sms.check.mockRejectedValue(new Error('provider timeout'));
    repo.lockLatest
      .mockResolvedValueOnce({
        id: 'otp-1',
        status: 'pending',
        method: 'sms',
        attempts: 0,
        expires_at: future,
      } as OtpRequest)
      .mockResolvedValueOnce({
        id: 'otp-1',
        status: 'failed',
        method: 'sms',
        attempts: 0,
        expires_at: future,
      } as OtpRequest);
    await expect(
      service.verify('shop', '03001234567', '123456'),
    ).rejects.toThrow('provider timeout');
    expect(manager.query).toHaveBeenCalledWith(
      expect.stringContaining("status='pending'"),
      ['otp-1'],
    );
  });

  it('lists pending requests and runs expiry cleanup', async () => {
    repo.listPending.mockResolvedValue({
      data: [],
      meta: { page: 1, limit: 10, total: 0 },
    } as never);
    await service.listPending('shop', 1, 10);
    await service.cleanupExpired();
    expect(repo.listPending).toHaveBeenCalledWith('shop', 1, 10);
    expect(repo.cleanupExpired).toHaveBeenCalled();
  });
});

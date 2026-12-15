import { ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TwilioVerify } from './twilio-verify';

describe('TwilioVerify', () => {
  const config = new ConfigService({
    TWILIO_ACCOUNT_SID: 'ACfixture',
    TWILIO_AUTH_TOKEN: 'fixture-token',
    TWILIO_VERIFY_SERVICE_SID: 'VAfixture',
  });
  const provider = new TwilioVerify(config);
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    fetchMock = jest.spyOn(global, 'fetch');
  });

  afterEach(() => fetchMock.mockRestore());

  it('starts an SMS verification through the Verify API', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ sid: 'VEfixture' }), { status: 201 }),
    );
    await expect(provider.send('+923001234567')).resolves.toBe('VEfixture');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://verify.twilio.com/v2/Services/VAfixture/Verifications',
      expect.objectContaining({
        method: 'POST',
        body: new URLSearchParams({ To: '+923001234567', Channel: 'sms' }),
      }),
    );
  });

  it('checks a verification and treats an unknown or expired Verify record as invalid', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: 'approved' }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response('', { status: 404 }));
    await expect(provider.check('+923001234567', '123456')).resolves.toBe(true);
    await expect(provider.check('+923001234567', '123456')).resolves.toBe(
      false,
    );
  });

  it('maps transport and credential errors to a safe service-unavailable response', async () => {
    fetchMock.mockRejectedValue(new Error('network details'));
    await expect(provider.send('+923001234567')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    const unconfigured = new TwilioVerify(new ConfigService({}));
    await expect(unconfigured.send('+923001234567')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});

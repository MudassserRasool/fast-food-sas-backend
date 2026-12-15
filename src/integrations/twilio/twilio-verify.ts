import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface VerifyProvider {
  send(phone: string): Promise<string>;
  check(phone: string, code: string): Promise<boolean>;
}

@Injectable()
export class TwilioVerify implements VerifyProvider {
  constructor(private readonly config: ConfigService) {}

  async send(phone: string): Promise<string> {
    const service = this.required('TWILIO_VERIFY_SERVICE_SID');
    const result = await this.call(service, 'Verifications', {
      To: phone,
      Channel: 'sms',
    });
    return typeof result.sid === 'string' ? result.sid : '';
  }

  async check(phone: string, code: string): Promise<boolean> {
    const service = this.required('TWILIO_VERIFY_SERVICE_SID');
    const result = await this.call(service, 'VerificationCheck', {
      To: phone,
      Code: code,
    });
    return result.status === 'approved';
  }

  private async call(
    service: string,
    endpoint: string,
    body: Record<string, string>,
  ) {
    const sid = this.required('TWILIO_ACCOUNT_SID');
    const token = this.required('TWILIO_AUTH_TOKEN');
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), 5000);
    try {
      const response = await fetch(
        `https://verify.twilio.com/v2/Services/${encodeURIComponent(service)}/${endpoint}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams(body),
          signal: abort.signal,
        },
      );
      if (endpoint === 'VerificationCheck' && response.status === 404)
        return { status: 'expired' };
      if (!response.ok)
        throw new Error(`Twilio Verify returned ${response.status}`);
      return (await response.json()) as Record<string, unknown>;
    } catch {
      throw new ServiceUnavailableException(
        'SMS verification is temporarily unavailable',
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  private required(key: string) {
    const value = this.config.get<string>(key);
    if (!value)
      throw new ServiceUnavailableException(
        'SMS verification is not configured',
      );
    return value;
  }
}

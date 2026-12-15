import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createTransport } from 'nodemailer';

@Injectable()
export class MailerService {
  constructor(private readonly config: ConfigService) {}

  async sendPasswordReset(email: string, token: string): Promise<void> {
    const transport = createTransport(
      this.config.getOrThrow<string>('SMTP_URL'),
    );
    const url = new URL(this.config.getOrThrow<string>('PASSWORD_RESET_URL'));
    url.searchParams.set('token', token);
    await transport.sendMail({
      from: this.config.getOrThrow<string>('MAIL_FROM'),
      to: email,
      subject: 'Reset your FoodSaaS password',
      text:
        'Use this link within 30 minutes to reset your password: ' + url.href,
    });
  }
}

import { ConfigService } from '@nestjs/config';
import { createTransport } from 'nodemailer';
import { MailerService } from './mailer.service';

jest.mock('nodemailer', () => ({ createTransport: jest.fn() }));

describe('MailerService', () => {
  it('sends a reset link through the configured SMTP transport', async () => {
    const sendMail = jest.fn().mockResolvedValue({});
    jest
      .mocked(createTransport)
      .mockReturnValue({ sendMail } as unknown as ReturnType<
        typeof createTransport
      >);
    const config = new ConfigService({
      SMTP_URL: 'smtp://fixture.invalid',
      MAIL_FROM: 'support@fixture.invalid',
      PASSWORD_RESET_URL: 'https://fixture.invalid/reset',
    });
    await new MailerService(config).sendPasswordReset(
      'customer@fixture.invalid',
      'secret',
    );
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'customer@fixture.invalid',
        text: expect.stringContaining('token=secret') as unknown,
      }),
    );
  });
});

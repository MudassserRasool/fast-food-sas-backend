import { ConfigService } from '@nestjs/config';
import { PlatformSettingsService } from './platform-settings.service';
import { PlatformSettingsRepository } from './platform-settings.repository';
import { SuspensionMode } from '../../common/constants/shop-state';

describe('PlatformSettingsService', () => {
  const repository = {
    get: jest.fn(),
    update: jest.fn(),
  } as unknown as jest.Mocked<PlatformSettingsRepository>;

  it('reads settings through the repository', async () => {
    repository.get.mockResolvedValue({
      defaultSuspensionMode: SuspensionMode.Offline,
    } as never);
    expect(
      await new PlatformSettingsService(repository, new ConfigService()).get(),
    ).toHaveProperty('defaultSuspensionMode', SuspensionMode.Offline);
  });

  it('requires Twilio credentials before enabling readiness', () => {
    expect(() =>
      new PlatformSettingsService(repository, new ConfigService()).update(
        { twilioReady: true },
        'admin',
      ),
    ).toThrow();
  });

  it('updates the default mode without requiring SMS credentials', async () => {
    await new PlatformSettingsService(repository, new ConfigService()).update(
      { defaultSuspensionMode: SuspensionMode.HideProducts },
      'admin',
    );
    expect(repository.update.mock.calls).toContainEqual([
      { defaultSuspensionMode: SuspensionMode.HideProducts },
      'admin',
    ]);
  });

  it('allows readiness when credentials are configured', async () => {
    const config = new ConfigService({
      TWILIO_ACCOUNT_SID: 'sid',
      TWILIO_AUTH_TOKEN: 'secret',
      TWILIO_VERIFY_SERVICE_SID: 'verify',
    });
    await new PlatformSettingsService(repository, config).update(
      { twilioReady: true },
      'admin',
    );
    expect(repository.update.mock.calls).toContainEqual([
      { twilioReady: true },
      'admin',
    ]);
  });
});

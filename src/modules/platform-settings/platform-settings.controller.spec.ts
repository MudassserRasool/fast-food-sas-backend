import { PlatformSettingsController } from './platform-settings.controller';
import { PlatformSettingsService } from './platform-settings.service';
import { Role } from '../../common/constants/access';

describe('PlatformSettingsController', () => {
  const get = jest.fn().mockResolvedValue({ ready: true });
  const update = jest.fn().mockResolvedValue({ ready: true });
  const controller = new PlatformSettingsController({
    get,
    update,
  } as unknown as PlatformSettingsService);

  it('returns the platform settings', async () => {
    await expect(controller.get()).resolves.toEqual({ ready: true });
  });

  it('passes the actor to the update service', async () => {
    await controller.update(
      { twilioReady: false },
      {
        user: {
          userId: 'admin',
          sessionId: 'session',
          role: Role.SuperAdmin,
          shopId: null,
        },
      },
    );
    expect(update).toHaveBeenCalledWith({ twilioReady: false }, 'admin');
  });
});

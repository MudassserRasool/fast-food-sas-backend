import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { PlatformSettings } from './entities/platform-settings.entity';
import { UpdatePlatformSettingsDto } from './dto/update-platform-settings.dto';
import { SuspensionMode } from '../../common/constants/shop-state';

@Injectable()
export class PlatformSettingsRepository {
  constructor(private readonly database: DataSource) {}

  async get() {
    await this.database.query(
      'INSERT INTO platform_settings (default_suspension_mode) VALUES ($1) ON CONFLICT (singleton) DO NOTHING',
      [SuspensionMode.BlockCheckout],
    );
    return this.database
      .getRepository(PlatformSettings)
      .findOneByOrFail({ singleton: true });
  }

  async update(input: UpdatePlatformSettingsDto, actorId: string) {
    await this.get();
    return this.database.transaction(async (manager) => {
      const repository = manager.getRepository(PlatformSettings);
      const before = await repository.findOneOrFail({
        where: { singleton: true },
        lock: { mode: 'pessimistic_write' },
      });
      await repository.update(before.id, input);
      const after = await repository.findOneByOrFail({ id: before.id });
      await manager.query(
        'INSERT INTO audit_logs (actor_type,actor_id,action,entity_type,entity_id,before,after) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [
          'user',
          actorId,
          'settings.updated',
          'platform_settings',
          before.id,
          JSON.stringify(before),
          JSON.stringify(after),
        ],
      );
      return after;
    });
  }
}

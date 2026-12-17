import { serializable } from '../../core/database/transaction-context';
import { Injectable } from '@nestjs/common';
import { PrismaClient, Prisma } from '@prisma/client';
import { UpdatePlatformSettingsDto } from './dto/update-platform-settings.dto';
import { SuspensionMode } from '../../common/constants/shop-state';

@Injectable()
export class PlatformSettingsRepository {
  constructor(private readonly database: PrismaClient) {}

  async get() {
    await this.database.platform_settings.createMany({
      data: { defaultSuspensionMode: SuspensionMode.BlockCheckout },
      skipDuplicates: true,
    });
    return this.database.platform_settings.findUniqueOrThrow({
      where: { singleton: true },
    });
  }

  async update(input: UpdatePlatformSettingsDto, actorId: string) {
    await this.get();
    return serializable(this.database, async (tx) => {
      const where = { singleton: true };
      const before = await tx.platform_settings.findUniqueOrThrow({ where });
      const after = await tx.platform_settings.update({ where, data: input });
      await tx.audit_logs.create({
        data: {
          actor_type: 'user',
          actor_id: actorId,
          action: 'settings.updated',
          entity_type: 'platform_settings',
          entity_id: before.id,
          before: JSON.parse(JSON.stringify(before)) as Prisma.InputJsonObject,
          after: JSON.parse(JSON.stringify(after)) as Prisma.InputJsonObject,
        },
      });
      return after;
    });
  }
}

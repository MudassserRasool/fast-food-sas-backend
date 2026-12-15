import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Tone } from './entities/tone.entity';

@Injectable()
export class ToneRepository {
  constructor(private readonly database: DataSource) {}

  list() {
    return this.database.getRepository(Tone).find({ order: { name: 'ASC' } });
  }

  find(id: string) {
    return this.database.getRepository(Tone).findOneBy({ id });
  }

  create(name: string, filePath: string) {
    return this.database.getRepository(Tone).save({ name, filePath });
  }

  async rename(id: string, name: string) {
    await this.database.getRepository(Tone).update(id, { name });
    return this.find(id);
  }

  async deleteWithReplacement(
    id: string,
    replacementId?: string,
  ): Promise<boolean> {
    return this.database.transaction(async (manager) => {
      await manager.query('LOCK TABLE tones IN SHARE ROW EXCLUSIVE MODE');
      if (replacementId) {
        const replacement = await manager
          .getRepository(Tone)
          .findOneBy({ id: replacementId });
        if (!replacement || replacementId === id) return false;
      }
      const usage: { count: string }[] = await manager.query(
        'SELECT count(*) FROM shops WHERE notification_tone_id = $1',
        [id],
      );
      if (Number(usage[0].count) > 0 && !replacementId) return false;
      await manager.query(
        'UPDATE shops SET notification_tone_id = $1, updated_at = now() WHERE notification_tone_id = $2',
        [replacementId ?? null, id],
      );
      await manager.getRepository(Tone).delete(id);
      return true;
    });
  }
}

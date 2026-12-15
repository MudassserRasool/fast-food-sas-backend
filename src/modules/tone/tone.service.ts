import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ToneRepository } from './tone.repository';
import {
  StorageService,
  StorageVisibility,
} from '../../core/storage/storage.service';

@Injectable()
export class ToneService {
  constructor(
    private readonly repository: ToneRepository,
    private readonly storage: StorageService,
  ) {}

  list() {
    return this.repository.list();
  }

  async get(id: string) {
    const tone = await this.repository.find(id);
    if (!tone) throw new NotFoundException('Tone not found');
    return tone;
  }

  async upload(name: string, bytes: Buffer, mime: string) {
    const wav =
      bytes.subarray(0, 4).toString() === 'RIFF' &&
      bytes.subarray(8, 12).toString() === 'WAVE';
    const mp3 =
      bytes.subarray(0, 3).toString() === 'ID3' ||
      (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0);
    if (
      !name.trim() ||
      name.length > 100 ||
      bytes.length > 5 * 1024 * 1024 ||
      !(
        (wav && ['audio/wav', 'audio/x-wav'].includes(mime)) ||
        (mp3 && mime === 'audio/mpeg')
      )
    ) {
      throw new BadRequestException(
        'Upload a WAV or MP3 tone of at most 5 MB with a name',
      );
    }
    const filePath = await this.storage.write({
      ownerId: 'tones',
      bytes,
      extension: wav ? 'wav' : 'mp3',
      visibility: StorageVisibility.Public,
    });
    try {
      return await this.repository.create(name.trim(), filePath);
    } catch (error) {
      await this.storage.remove(filePath);
      throw error;
    }
  }

  async rename(id: string, name: string) {
    await this.get(id);
    if (!name.trim()) throw new BadRequestException('A tone name is required');
    return this.repository.rename(id, name.trim());
  }

  async remove(id: string, replacementId?: string) {
    const tone = await this.get(id);
    if (!(await this.repository.deleteWithReplacement(id, replacementId))) {
      throw new ConflictException(
        'Choose a different replacement tone when this tone is in use',
      );
    }
    await this.storage.remove(tone.filePath);
    return { deleted: true };
  }

  async read(id: string) {
    const tone = await this.get(id);
    return {
      bytes: await this.storage.read(tone.filePath),
      mime: tone.filePath.endsWith('.wav') ? 'audio/wav' : 'audio/mpeg',
    };
  }
}

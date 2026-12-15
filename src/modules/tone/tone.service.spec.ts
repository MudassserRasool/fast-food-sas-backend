import { ToneService } from './tone.service';
import { ToneRepository } from './tone.repository';
import { StorageService } from '../../core/storage/storage.service';
import { Tone } from './entities/tone.entity';

describe('ToneService', () => {
  let repository: jest.Mocked<ToneRepository>;
  let storage: jest.Mocked<StorageService>;
  let service: ToneService;
  const tone = {
    id: 'tone',
    name: 'Chime',
    filePath: 'public/tones/chime.wav',
  } as Tone;
  const wav = Buffer.from('RIFF0000WAVEaudio');

  beforeEach(() => {
    repository = {
      list: jest.fn(),
      find: jest.fn().mockResolvedValue(tone),
      create: jest.fn().mockResolvedValue(tone),
      rename: jest.fn(),
      deleteWithReplacement: jest.fn().mockResolvedValue(true),
    } as unknown as jest.Mocked<ToneRepository>;
    storage = {
      write: jest.fn().mockResolvedValue(tone.filePath),
      read: jest.fn().mockResolvedValue(wav),
      remove: jest.fn(),
    };
    service = new ToneService(repository, storage);
  });

  it('lists the shared tones', async () => {
    repository.list.mockResolvedValue([tone]);
    expect(await service.list()).toEqual([tone]);
  });

  it('uploads a validated WAV file', async () => {
    expect(await service.upload('Chime', wav, 'audio/wav')).toBe(tone);
  });

  it('uploads a validated MP3 file', async () => {
    expect(
      await service.upload('Chime', Buffer.from('ID3audio'), 'audio/mpeg'),
    ).toBe(tone);
  });

  it('rejects a file with an unsupported signature', async () => {
    await expect(
      service.upload('Chime', Buffer.from('text'), 'audio/wav'),
    ).rejects.toThrow();
  });

  it('cleans up a file when its database write fails', async () => {
    repository.create.mockRejectedValue(new Error('database failure'));
    await expect(service.upload('Chime', wav, 'audio/wav')).rejects.toThrow();
    expect(storage.remove.mock.calls).toContainEqual([tone.filePath]);
  });

  it('rejects an unknown tone', async () => {
    repository.find.mockResolvedValue(null);
    await expect(service.get('missing')).rejects.toThrow();
  });

  it('renames an existing tone', async () => {
    await service.rename('tone', 'New name');
    expect(repository.rename.mock.calls).toContainEqual(['tone', 'New name']);
  });

  it('rejects a blank name', async () => {
    await expect(service.rename('tone', ' ')).rejects.toThrow();
  });

  it('deletes an unused tone and its file', async () => {
    await expect(service.remove('tone')).resolves.toEqual({ deleted: true });
    expect(storage.remove.mock.calls).toContainEqual([tone.filePath]);
  });

  it('requires a valid replacement for a tone in use', async () => {
    repository.deleteWithReplacement.mockResolvedValue(false);
    await expect(service.remove('tone')).rejects.toThrow();
    expect(storage.remove.mock.calls).toHaveLength(0);
  });

  it('reads a tone with its audio MIME type', async () => {
    await expect(service.read('tone')).resolves.toEqual({
      bytes: wav,
      mime: 'audio/wav',
    });
  });

  it('reads an MP3 tone with its MIME type', async () => {
    repository.find.mockResolvedValue({
      ...tone,
      filePath: 'public/tones/chime.mp3',
    });
    await expect(service.read('tone')).resolves.toHaveProperty(
      'mime',
      'audio/mpeg',
    );
  });
});

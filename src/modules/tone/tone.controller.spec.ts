import { ToneController } from './tone.controller';
import { ToneService } from './tone.service';

describe('ToneController', () => {
  const list = jest.fn().mockResolvedValue([]);
  const upload = jest.fn().mockResolvedValue({ id: 'tone' });
  const rename = jest.fn().mockResolvedValue({ id: 'tone' });
  const remove = jest.fn().mockResolvedValue({ deleted: true });
  const controller = new ToneController({
    list,
    upload,
    rename,
    remove,
  } as unknown as ToneService);

  it('returns the tone list', async () => {
    await expect(controller.list()).resolves.toEqual([]);
  });

  it('requires an upload file', () => {
    expect(() => controller.upload({ name: 'Chime' })).toThrow();
  });

  it('passes the uploaded bytes to validation', async () => {
    const file = { buffer: Buffer.from('RIFF0000WAVE'), mimetype: 'audio/wav' };
    await controller.upload({ name: 'Chime' }, file);
    expect(upload).toHaveBeenCalledWith('Chime', file.buffer, file.mimetype);
  });

  it('renames the requested tone', async () => {
    await controller.rename('tone', { name: 'New' });
    expect(rename).toHaveBeenCalledWith('tone', 'New');
  });

  it('passes the replacement choice to deletion', async () => {
    await controller.remove('tone', 'replacement');
    expect(remove).toHaveBeenCalledWith('tone', 'replacement');
  });
});

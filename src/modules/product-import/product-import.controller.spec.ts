import { ProductImportController } from './product-import.controller';
import { ProductImportService } from './product-import.service';
import { Role } from '../../common/constants/access';

describe('ProductImportController', () => {
  const create = jest.fn().mockResolvedValue({ id: 'batch' });
  const validate = jest.fn().mockResolvedValue({ valid: 1 });
  const commit = jest.fn().mockResolvedValue({ imported: [] });
  const controller = new ProductImportController({
    create,
    validate,
    commit,
  } as unknown as ProductImportService);
  const request = {
    user: {
      userId: 'user',
      sessionId: 'session',
      role: Role.Shopkeeper,
      shopId: 'shop',
    },
  };

  it('creates a batch under the authenticated tenant', async () => {
    await controller.create(request);
    expect(create).toHaveBeenCalledWith('shop');
  });
  it('validates the requested tenant batch', async () => {
    await controller.validate(request, 'batch');
    expect(validate).toHaveBeenCalledWith('shop', 'batch');
  });
  it('commits the requested tenant batch', async () => {
    await controller.commit(request, 'batch');
    expect(commit).toHaveBeenCalledWith('shop', 'batch');
  });
  it('requires a supported upload and file', () => {
    expect(() => controller.upload(request, 'batch', 'exe')).toThrow();
  });
});

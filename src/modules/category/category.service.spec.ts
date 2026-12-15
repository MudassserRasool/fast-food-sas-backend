import type { TransactionContext } from '../../core/database/transaction-context';
import { CategoryService } from './category.service';
import { CategoryRepository } from './category.repository';
import { Category } from './entities/category.entity';

describe('CategoryService', () => {
  let repository: jest.Mocked<CategoryRepository>;
  let service: CategoryService;
  const category = { id: 'category', shopId: 'shop', name: 'Menu' } as Category;
  beforeEach(() => {
    repository = {
      list: jest.fn().mockResolvedValue([[category], 1]),
      find: jest.fn().mockResolvedValue(category),
      create: jest.fn().mockResolvedValue(category),
      update: jest.fn().mockResolvedValue(category),
      remove: jest.fn(),
    } as unknown as jest.Mocked<CategoryRepository>;
    service = new CategoryService(repository);
  });

  it('paginates the authenticated shop categories', async () => {
    await expect(service.list('shop', 1, 20)).resolves.toMatchObject({
      meta: { total: 1 },
    });
  });
  it('rejects an unknown category', async () => {
    repository.find.mockResolvedValue(null);
    await expect(service.get('shop', 'other')).rejects.toThrow();
  });
  it('trims category names when creating', async () => {
    await service.create('shop', { name: ' Menu ' });
    expect(repository.create.mock.calls).toContainEqual([
      'shop',
      { name: 'Menu' },
    ]);
  });
  it('rejects blank creation names', () => {
    expect(() => service.create('shop', { name: ' ' })).toThrow();
  });
  it('rejects blank replacement names', async () => {
    await expect(
      service.update('shop', 'category', { name: ' ' }),
    ).rejects.toThrow();
  });
  it('updates category ordering without changing the name', async () => {
    await expect(
      service.update('shop', 'category', { sortOrder: 1 }),
    ).resolves.toBe(category);
  });
  it('trims edited names', async () => {
    await service.update('shop', 'category', { name: ' New ' });
    expect(repository.update.mock.calls).toContainEqual([
      'shop',
      'category',
      { name: 'New' },
    ]);
  });
  it('deletes an empty category', async () => {
    await expect(service.remove('shop', 'category')).resolves.toEqual({
      deleted: true,
    });
  });
  it('reports active products preventing deletion', async () => {
    repository.remove.mockRejectedValue({ code: '23514' });
    await expect(service.remove('shop', 'category')).rejects.toThrow(
      'Move active products',
    );
  });
  it('propagates other database failures', async () => {
    repository.remove.mockRejectedValue(new Error('offline'));
    await expect(service.remove('shop', 'category')).rejects.toThrow('offline');
  });
  it('passes the shared transaction to category import', async () => {
    const importCategory = jest.fn().mockResolvedValue(category);
    const context = {} as TransactionContext;
    const importer = new CategoryService({
      importCategory,
    } as unknown as CategoryRepository);
    await expect(
      importer.importCategory('shop', 'Menu', context),
    ).resolves.toBe(category);
    expect(importCategory).toHaveBeenCalledWith('shop', 'Menu', context);
  });
});

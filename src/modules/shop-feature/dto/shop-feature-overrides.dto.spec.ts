import { ValidationPipe } from '@nestjs/common';
import { AssignShopModelDto } from './shop-feature-overrides.dto';

describe('Shop model assignment payload', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });
  const parse = (body: object) =>
    pipe.transform(body, { type: 'body', metatype: AssignShopModelDto });

  it.each(['a1000000-0000-4000-8000-000000000001', null])(
    'accepts %s',
    async (businessModelId) => {
      await expect(parse({ businessModelId })).resolves.toEqual({
        businessModelId,
      });
    },
  );
  it.each([
    {},
    { businessModelId: 'bad' },
    { businessModelId: null, shopId: 'extra' },
  ])('rejects invalid input %j', async (body) => {
    await expect(parse(body)).rejects.toThrow();
  });
});

import { BadRequestException, type ExecutionContext } from '@nestjs/common';
import { IsString } from 'class-validator';
import { firstValueFrom, of } from 'rxjs';
import { requestValidation, ResponseInterceptor } from './configure-app';

class ExampleDto {
  @IsString()
  name!: string;
}

describe('request validation', () => {
  it('rejects undeclared fields', async () => {
    await expect(
      requestValidation.transform(
        { name: 'menu', extra: true },
        { type: 'body', metatype: ExampleDto },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('ResponseInterceptor', () => {
  it.each([
    ['application/json', { success: true, data: 'body' }],
    ['text/csv', 'body'],
  ])('handles %s responses', async (contentType, expected) => {
    const context = {
      switchToHttp: () => ({
        getResponse: () => ({ getHeader: () => contentType }),
      }),
    } as unknown as ExecutionContext;
    await expect(
      firstValueFrom(
        new ResponseInterceptor().intercept(context, {
          handle: () => of('body'),
        }),
      ),
    ).resolves.toEqual(expected);
  });
});

import { ConfigService } from '@nestjs/config';
import { ShareLinkService } from './share-link.service';

describe('ShareLinkService', () => {
  const service = new ShareLinkService(
    new ConfigService({
      FILE_SHARE_SECRET: 'fixture-secret-with-more-than-32-characters',
    }),
  );

  it('authorizes exactly the signed file', () => {
    const token = service.issue(
      'private/shop/proof.png',
      new Date(Date.now() + 60000),
    );
    expect(service.resolve(token)).toBe('private/shop/proof.png');
  });

  it('rejects a modified link', () => {
    const token = service.issue(
      'private/shop/proof.png',
      new Date(Date.now() + 60000),
    );
    expect(() => service.resolve('changed' + token)).toThrow();
  });

  it('rejects malformed links', () => {
    expect(() => service.resolve('invalid')).toThrow();
  });

  it('rejects an expired link', () => {
    jest.useFakeTimers();
    try {
      const token = service.issue(
        'private/shop/proof.png',
        new Date(Date.now() + 1000),
      );
      jest.advanceTimersByTime(1001);
      expect(() => service.resolve(token)).toThrow();
    } finally {
      jest.useRealTimers();
    }
  });

  it('requires a future expiry', () => {
    expect(() => service.issue('file', new Date(0))).toThrow();
  });

  it('requires a long signing secret', () => {
    expect(
      () =>
        new ShareLinkService(new ConfigService({ FILE_SHARE_SECRET: 'short' })),
    ).toThrow();
  });
});

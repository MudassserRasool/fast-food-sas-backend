import { ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';

@Injectable()
export class ShareLinkService {
  private readonly secret: string;

  constructor(config: ConfigService) {
    this.secret = config.getOrThrow<string>('FILE_SHARE_SECRET');
    if (this.secret.length < 32)
      throw new Error('FILE_SHARE_SECRET must contain at least 32 characters');
  }

  issue(path: string, expiresAt: Date): string {
    if (
      !Number.isFinite(expiresAt.getTime()) ||
      expiresAt.getTime() <= Date.now()
    ) {
      throw new ForbiddenException('Share expiry must be in the future');
    }
    const payload = Buffer.from(
      JSON.stringify({ path, expiresAt: expiresAt.getTime() }),
    ).toString('base64url');
    return payload + '.' + this.signature(payload);
  }

  resolve(token: string): string {
    const [payload, signature, extra] = token.split('.');
    if (!payload || !signature || extra)
      throw new ForbiddenException('Invalid file link');
    const expected = Buffer.from(this.signature(payload));
    const actual = Buffer.from(signature);
    if (
      expected.length !== actual.length ||
      !timingSafeEqual(expected, actual)
    ) {
      throw new ForbiddenException('Invalid file link');
    }
    let data: unknown;
    try {
      data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    } catch {
      throw new ForbiddenException('Invalid file link');
    }
    const value = data as { path?: unknown; expiresAt?: unknown } | null;
    if (
      !value ||
      typeof value.path !== 'string' ||
      typeof value.expiresAt !== 'number' ||
      value.expiresAt <= Date.now()
    ) {
      throw new ForbiddenException('File link expired or invalid');
    }
    return value.path;
  }

  private signature(payload: string): string {
    return createHmac('sha256', this.secret)
      .update(payload)
      .digest('base64url');
  }
}

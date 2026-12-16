import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomInt,
} from 'node:crypto';
import { normalizePhone } from '../../common/utils/phone';
import { RealtimeService } from '../../core/realtime/realtime.service';
import { BlockedNumberService } from '../blocked-number/blocked-number.service';
import { CustomerService } from '../customer/customer.service';
import { OtpRepository } from './otp.repository';
import type { VerifyProvider } from '../../integrations/twilio/twilio-verify';
export const VERIFY_PROVIDER = 'VERIFY_PROVIDER';

@Injectable()
export class OtpService {
  constructor(
    private readonly repository: OtpRepository,
    private readonly blocked: BlockedNumberService,
    private readonly customers: CustomerService,
    private readonly config: ConfigService,
    @Inject(VERIFY_PROVIDER)
    private readonly sms: VerifyProvider,
    private readonly realtime: RealtimeService,
  ) {}

  async request(shopId: string, rawPhone: string, ip: string) {
    const phone = normalizePhone(rawPhone);
    await this.blocked.assertNotBlocked(shopId, phone);
    const ipHash = this.hashIp(ip);
    const issued = await this.repository.transaction(async (context) => {
      await context.manager.query(
        'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
        [shopId + ':' + phone, ipHash],
      );
      const currentShop = await this.repository.shop(shopId, context.manager);
      if (!currentShop || currentShop.status !== 'approved')
        throw this.shopUnavailable();
      if (currentShop.otp_method === 'sms' && !currentShop.twilio_ready)
        throw new ServiceUnavailableException({
          code: 'SMS_OTP_UNAVAILABLE',
          message:
            'SMS verification is currently unavailable. Please contact the shop.',
        });
      const counts = await this.repository.recentCounts(
        shopId,
        phone,
        ipHash,
        context.manager,
      );
      if (Number(counts.phone_count) >= 5 || Number(counts.ip_count) >= 20)
        throw new HttpException(
          'Too many verification requests',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      if (
        counts.last_phone_at &&
        Date.now() - new Date(counts.last_phone_at).getTime() < 60_000
      )
        throw new HttpException(
          'Wait before requesting another code',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      const code =
        currentShop.otp_method === 'manual'
          ? String(randomInt(100000, 1000000))
          : null;
      const ciphertext = code ? this.encrypt(code) : null;
      const request = await this.repository.create(
        shopId,
        phone,
        currentShop.otp_method,
        currentShop.otp_method === 'manual' ? ciphertext : null,
        ipHash,
        context,
      );
      return {
        request,
        method: currentShop.otp_method,
        toneId: currentShop.notification_tone_id,
      };
    });

    const { request } = issued;
    if (issued.method === 'sms') {
      try {
        const providerReference = await this.sms.send(phone);
        await this.repository.setProviderReference(
          request.id,
          providerReference,
        );
      } catch (error) {
        await this.repository.fail(request.id);
        throw error;
      }
    }
    this.realtime.publish('otp.requested', {
      shopId,
      requestId: request.id,
      toneId: issued.toneId,
    });
    return { requestId: request.id, expiresIn: 300, delivery: request.method };
  }

  async requestForSlug(slug: string, phone: string, ip: string) {
    const shopId = await this.repository.shopBySlug(slug);
    if (!shopId) throw new NotFoundException('Shop not found');
    return this.request(shopId, phone, ip);
  }

  async verify(
    shopId: string,
    rawPhone: string,
    rawCode: string,
    name?: string,
  ) {
    const phone = normalizePhone(rawPhone);
    await this.blocked.assertNotBlocked(shopId, phone);
    if (!/^\d{6}$/.test(rawCode))
      throw new BadRequestException('Enter a six-digit code');
    const snapshot = await this.repository.transaction(async (context) => {
      const row = await this.repository.lockLatest(
        shopId,
        phone,
        context.manager,
      );
      const shop = await this.repository.shop(shopId, context.manager);
      if (!shop || shop.status !== 'approved') {
        if (row?.status === 'pending')
          await this.repository.updateStatus(row.id, 'expired', context);
        return { type: 'shop-unavailable' as const };
      }
      if (!row || row.status !== 'pending') return { type: 'invalid' as const };
      await this.blocked.assertNotBlocked(shopId, phone, context);
      if (row.expires_at <= new Date()) {
        await this.repository.updateStatus(row.id, 'expired', context);
        return { type: 'expired' as const };
      }
      if (row.attempts >= 5) {
        await this.repository.updateStatus(row.id, 'locked', context);
        return { type: 'locked' as const };
      }
      if (row.method === 'manual') {
        const valid =
          row.code_ciphertext && this.decrypt(row.code_ciphertext) === rawCode;
        if (!valid) {
          const attempts = row.attempts + 1;
          await this.repository.incrementAttempts(row.id, attempts, context);
          return {
            type: attempts >= 5 ? ('locked' as const) : ('wrong' as const),
          };
        }
        await this.repository.updateStatus(row.id, 'used', context);
        const customerIdentity = await this.customers.verifiedSession(
          shopId,
          phone,
          name?.trim() || 'Customer',
          context,
        );
        return { type: 'success' as const, customerIdentity };
      }
      await context.manager.query(
        "UPDATE otp_requests SET status='failed',updated_at=now() WHERE id=$1",
        [row.id],
      );
      return { type: 'sms-check' as const, id: row.id, attempts: row.attempts };
    });

    if (snapshot.type === 'invalid')
      throw new BadRequestException('Code is invalid or expired');
    if (snapshot.type === 'shop-unavailable') throw this.shopUnavailable();
    if (snapshot.type === 'wrong')
      throw new BadRequestException('Code is incorrect');
    if (snapshot.type === 'expired')
      throw new BadRequestException('Code has expired');
    if (snapshot.type === 'locked')
      throw new ForbiddenException('Code is locked');
    if (snapshot.type === 'success')
      return this.customers.token(snapshot.customerIdentity);
    if (snapshot.type === 'sms-check') {
      let valid = false;
      try {
        valid = await this.sms.check(phone, rawCode);
      } catch (error) {
        await this.repository.transaction(async (context) => {
          const row = await this.repository.lockLatest(
            shopId,
            phone,
            context.manager,
          );
          if (row?.id === snapshot.id && row.status === 'failed')
            await context.manager.query(
              "UPDATE otp_requests SET status='pending' WHERE id=$1",
              [snapshot.id],
            );
        });
        throw error;
      }
      const result = await this.repository.transaction(async (context) => {
        const row = await this.repository.lockLatest(
          shopId,
          phone,
          context.manager,
        );
        const shop = await this.repository.shop(shopId, context.manager);
        if (!row || row.id !== snapshot.id || row.status !== 'failed')
          return { type: 'conflict' as const };
        if (!shop || shop.status !== 'approved') {
          await this.repository.updateStatus(row.id, 'expired', context);
          return { type: 'shop-unavailable' as const };
        }
        await this.blocked.assertNotBlocked(shopId, phone, context);
        if (!valid) {
          const attempts = snapshot.attempts + 1;
          await this.repository.incrementAttempts(row.id, attempts, context);
          return {
            type: attempts >= 5 ? ('locked' as const) : ('wrong' as const),
          };
        }
        await this.repository.updateStatus(row.id, 'used', context);
        const customerIdentity = await this.customers.verifiedSession(
          shopId,
          phone,
          name?.trim() || 'Customer',
          context,
        );
        return {
          type: 'success' as const,
          token: await this.customers.token(customerIdentity),
        };
      });
      if (result.type === 'conflict')
        throw new ConflictException('Verification is already being processed');
      if (result.type === 'shop-unavailable') throw this.shopUnavailable();
      if (result.type === 'wrong')
        throw new BadRequestException('Code is incorrect');
      if (result.type === 'locked')
        throw new ForbiddenException('Code is locked');
      if (result.type === 'success') return result.token;
    }
    throw new BadRequestException('Code is invalid or expired');
  }

  async verifyForSlug(
    slug: string,
    phone: string,
    code: string,
    name?: string,
  ) {
    const shopId = await this.repository.shopBySlug(slug);
    if (!shopId) throw new NotFoundException('Shop not found');
    return this.verify(shopId, phone, code, name);
  }

  async reveal(shopId: string, requestId: string) {
    const request = await this.repository.reveal(shopId, requestId);
    if (!request?.code_ciphertext)
      throw new NotFoundException('OTP request not found');
    return {
      requestId,
      phone: request.phone_e164,
      code: this.decrypt(request.code_ciphertext),
      expiresAt: request.expires_at,
    };
  }

  listPending(shopId: string, page: number, limit: number) {
    return this.repository.listPending(shopId, page, limit);
  }

  cleanupExpired() {
    return this.repository.cleanupExpired();
  }

  private hashIp(ip: string) {
    const secret =
      this.config.get<string>('OTP_IP_HASH_SECRET') ??
      this.config.getOrThrow<string>('JWT_SECRET');
    return createHash('sha256')
      .update(secret)
      .update(':')
      .update(ip)
      .digest('hex');
  }

  private shopUnavailable() {
    return new ForbiddenException({
      code: 'SHOP_UNAVAILABLE',
      message: 'This storefront is currently unavailable',
    });
  }

  private encrypt(code: string) {
    const key = this.config.getOrThrow<string>('OTP_ENCRYPTION_KEY');
    if (Buffer.byteLength(key) !== 32)
      throw new Error('OTP_ENCRYPTION_KEY must be 32 bytes');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', Buffer.from(key), iv);
    const encrypted = Buffer.concat([
      cipher.update(code, 'utf8'),
      cipher.final(),
    ]);
    return [iv, cipher.getAuthTag(), encrypted]
      .map((part) => part.toString('base64url'))
      .join('.');
  }

  private decrypt(value: string) {
    const [iv, tag, encrypted] = value
      .split('.')
      .map((part) => Buffer.from(part, 'base64url'));
    const decipher = createDecipheriv(
      'aes-256-gcm',
      Buffer.from(this.config.getOrThrow<string>('OTP_ENCRYPTION_KEY')),
      iv,
    );
    decipher.setAuthTag(tag);
    return Buffer.concat([
      decipher.update(encrypted),
      decipher.final(),
    ]).toString('utf8');
  }
}

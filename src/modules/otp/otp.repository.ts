import { Injectable } from '@nestjs/common';
import { PrismaClient, Prisma } from '@prisma/client';
import {
  runWithTransaction,
  type TransactionContext,
} from '../../core/database/transaction-context';

export interface OtpRequest {
  id: string;
  shop_id: string;
  phone_e164: string;
  method: 'manual' | 'sms';
  code_ciphertext: string | null;
  provider_reference: string | null;
  status: 'pending' | 'used' | 'expired' | 'locked' | 'failed';
  attempts: number;
  expires_at: Date;
  requested_ip_hash: string;
  created_at: Date;
}

@Injectable()
export class OtpRepository {
  constructor(private readonly database: PrismaClient) {}

  transaction<T>(work: (context: TransactionContext) => Promise<T>) {
    return runWithTransaction(this.database, work);
  }

  async shop(shopId: string, manager?: Prisma.TransactionClient) {
    const shop = await (manager ?? this.database).shops.findFirst({
      where: { id: shopId, deletedAt: null },
      select: {
        id: true,
        status: true,
        otpMethod: true,
        notificationToneId: true,
      },
    });
    return shop
      ? {
          id: shop.id,
          status: shop.status,
          otp_method: shop.otpMethod as OtpRequest['method'],
          notification_tone_id: shop.notificationToneId,
        }
      : undefined;
  }

  async shopBySlug(slug: string) {
    return (
      await this.database.shops.findFirst({
        where: { slug, deletedAt: null },
        select: { id: true },
      })
    )?.id;
  }

  async create(
    shopId: string,
    phone: string,
    method: 'manual' | 'sms',
    ciphertext: string | null,
    ipHash: string,
    context: TransactionContext,
  ) {
    const key = { shop_id: shopId, phone_e164: phone };
    await context.manager.otp_requests.updateMany({
      where: { ...key, status: 'pending' },
      data: { status: 'expired', code_ciphertext: null },
    });
    return context.manager.otp_requests.create({
      data: {
        ...key,
        method,
        code_ciphertext: ciphertext,
        requested_ip_hash: ipHash,
        expires_at: new Date(Date.now() + 300000),
      },
    }) as Promise<OtpRequest>;
  }

  async setProviderReference(id: string, reference: string) {
    await this.database.otp_requests.updateMany({
      where: { id, status: 'pending' },
      data: { provider_reference: reference },
    });
  }

  async fail(id: string) {
    await this.database.otp_requests.updateMany({
      where: { id, status: 'pending' },
      data: { status: 'failed', code_ciphertext: null },
    });
  }

  async recentCounts(
    shopId: string,
    phone: string,
    ipHash: string,
    manager: Prisma.TransactionClient,
  ) {
    const created_at = { gt: new Date(Date.now() - 3600000) };
    const stats = await manager.otp_requests.aggregate({
      where: { shop_id: shopId, phone_e164: phone, created_at },
      _count: true,
      _max: { created_at: true },
    });
    const ip_count = await manager.otp_requests.count({
      where: { requested_ip_hash: ipHash, created_at },
    });
    return {
      phone_count: stats._count,
      last_phone_at: stats._max.created_at,
      ip_count,
    };
  }

  async lockLatest(
    shopId: string,
    phone: string,
    manager: Prisma.TransactionClient,
  ) {
    return ((await manager.otp_requests.findFirst({
      where: { shop_id: shopId, phone_e164: phone },
      orderBy: { created_at: 'desc' },
    })) ?? undefined) as OtpRequest | undefined;
  }

  async updateStatus(
    id: string,
    status: OtpRequest['status'],
    context: TransactionContext,
  ) {
    await context.manager.otp_requests.update({
      where: { id },
      data: { status, code_ciphertext: null },
    });
  }

  async incrementAttempts(
    id: string,
    attempts: number,
    context: TransactionContext,
  ) {
    await context.manager.otp_requests.update({
      where: { id },
      data: {
        attempts,
        status: attempts >= 5 ? 'locked' : 'pending',
        code_ciphertext: attempts >= 5 ? null : undefined,
      },
    });
  }

  async reveal(shopId: string, id: string) {
    return this.database.otp_requests.findFirst({
      where: {
        id,
        shop_id: shopId,
        status: 'pending',
        method: 'manual',
        expires_at: { gt: new Date() },
      },
    }) as Promise<OtpRequest | null>;
  }

  async listPending(shopId: string, page: number, limit: number) {
    const where = {
      shop_id: shopId,
      status: 'pending',
      expires_at: { gt: new Date() },
    };
    const [data, total] = await Promise.all([
      this.database.otp_requests.findMany({
        where,
        select: {
          id: true,
          phone_e164: true,
          method: true,
          status: true,
          expires_at: true,
          created_at: true,
        },
        orderBy: { created_at: 'desc' },
        take: limit,
        skip: (page - 1) * limit,
      }),
      this.database.otp_requests.count({ where }),
    ]);
    return { data, meta: { page, limit, total } };
  }

  async cleanupExpired() {
    await this.database.otp_requests.updateMany({
      where: { status: 'pending', expires_at: { lte: new Date() } },
      data: { status: 'expired', code_ciphertext: null },
    });
    await this.database.otp_requests.deleteMany({
      where: { created_at: { lt: new Date(Date.now() - 7 * 86400000) } },
    });
  }
}

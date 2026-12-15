import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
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
  constructor(private readonly database: DataSource) {}

  transaction<T>(work: (context: TransactionContext) => Promise<T>) {
    return runWithTransaction(this.database, work);
  }

  async shop(shopId: string, manager?: EntityManager) {
    const rows = (await (manager ?? this.database.manager).query(
      `SELECT id, status, otp_method, notification_tone_id FROM shops WHERE id = $1 AND deleted_at IS NULL${manager ? ' FOR SHARE' : ''}`,
      [shopId],
    )) as unknown as {
      id: string;
      status: string;
      otp_method: 'manual' | 'sms';
      notification_tone_id: string | null;
    }[];
    return rows[0] as
      | {
          id: string;
          status: string;
          otp_method: 'manual' | 'sms';
          notification_tone_id: string | null;
        }
      | undefined;
  }

  async shopBySlug(slug: string) {
    const rows = (await this.database.query(
      'SELECT id FROM shops WHERE slug=$1 AND deleted_at IS NULL',
      [slug],
    )) as unknown as { id: string }[];
    return rows[0]?.id as string | undefined;
  }

  async create(
    shopId: string,
    phone: string,
    method: 'manual' | 'sms',
    ciphertext: string | null,
    ipHash: string,
    context: TransactionContext,
  ) {
    const manager = context.manager;
    await manager.query(
      "UPDATE otp_requests SET status = 'expired', code_ciphertext = NULL, updated_at = now() WHERE shop_id = $1 AND phone_e164 = $2 AND status = 'pending'",
      [shopId, phone],
    );
    const rows = (await manager.query(
      "INSERT INTO otp_requests (shop_id,phone_e164,method,code_ciphertext,requested_ip_hash,expires_at) VALUES ($1,$2,$3,$4,$5,now() + interval '5 minutes') RETURNING *",
      [shopId, phone, method, ciphertext, ipHash],
    )) as unknown as OtpRequest[];
    return rows[0];
  }

  async setProviderReference(id: string, reference: string) {
    await this.database.query(
      "UPDATE otp_requests SET provider_reference=$2, updated_at=now() WHERE id=$1 AND status='pending'",
      [id, reference],
    );
  }

  async fail(id: string) {
    await this.database.query(
      "UPDATE otp_requests SET status='failed', code_ciphertext=NULL, updated_at=now() WHERE id=$1 AND status='pending'",
      [id],
    );
  }

  async recentCounts(
    shopId: string,
    phone: string,
    ipHash: string,
    manager: EntityManager,
  ) {
    const rows = (await manager.query(
      "SELECT count(*) FILTER (WHERE shop_id=$1 AND phone_e164=$2)::int AS phone_count, count(*) FILTER (WHERE requested_ip_hash=$3)::int AS ip_count, max(created_at) FILTER (WHERE shop_id=$1 AND phone_e164=$2) AS last_phone_at FROM otp_requests WHERE created_at > now() - interval '1 hour'",
      [shopId, phone, ipHash],
    )) as unknown as {
      phone_count: number;
      ip_count: number;
      last_phone_at: Date | null;
    }[];
    return rows[0];
  }

  async lockLatest(shopId: string, phone: string, manager: EntityManager) {
    const rows: OtpRequest[] = await manager.query(
      'SELECT * FROM otp_requests WHERE shop_id=$1 AND phone_e164=$2 ORDER BY created_at DESC LIMIT 1 FOR UPDATE',
      [shopId, phone],
    );
    return rows[0];
  }

  async updateStatus(
    id: string,
    status: OtpRequest['status'],
    context: TransactionContext,
  ) {
    await context.manager.query(
      'UPDATE otp_requests SET status=$2, code_ciphertext=NULL, updated_at=now() WHERE id=$1',
      [id, status],
    );
  }

  async incrementAttempts(
    id: string,
    attempts: number,
    context: TransactionContext,
  ) {
    await context.manager.query(
      "UPDATE otp_requests SET attempts=$2, status=CASE WHEN $2 >= 5 THEN 'locked' ELSE 'pending' END, code_ciphertext=CASE WHEN $2 >= 5 THEN NULL ELSE code_ciphertext END, updated_at=now() WHERE id=$1",
      [id, attempts],
    );
  }

  async reveal(shopId: string, id: string) {
    const rows: OtpRequest[] = await this.database.query(
      "SELECT * FROM otp_requests WHERE shop_id=$1 AND id=$2 AND method='manual' AND status='pending' AND expires_at > now()",
      [shopId, id],
    );
    return rows[0];
  }

  async listPending(shopId: string, page: number, limit: number) {
    const result = (await this.database.query(
      "SELECT id,phone_e164,method,status,expires_at,created_at FROM otp_requests WHERE shop_id=$1 AND status='pending' AND expires_at > now() ORDER BY created_at DESC LIMIT $2 OFFSET $3",
      [shopId, limit, (page - 1) * limit],
    )) as unknown as {
      id: string;
      phone_e164: string;
      method: string;
      status: string;
      expires_at: Date;
      created_at: Date;
    }[];
    const counts = (await this.database.query(
      "SELECT count(*)::int AS total FROM otp_requests WHERE shop_id=$1 AND status='pending' AND expires_at > now()",
      [shopId],
    )) as unknown as { total: number }[];
    return {
      data: result,
      meta: { page, limit, total: Number(counts[0].total) },
    };
  }

  async cleanupExpired() {
    await this.database.query(
      "UPDATE otp_requests SET status='expired', code_ciphertext=NULL, updated_at=now() WHERE status='pending' AND expires_at <= now()",
    );
    await this.database.query(
      "DELETE FROM otp_requests WHERE created_at < now() - interval '7 days'",
    );
  }
}

import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import {
  StorageService,
  StorageVisibility,
} from '../../core/storage/storage.service';
import { ReceiptPdfAdapter, type ReceiptPdfData } from './receipt-pdf.adapter';

const RECEIPT_TTL_DAYS = 30;

interface ReceiptRow {
  id: string;
  shop_id: string;
  order_id: string;
  file_path: string;
  share_token_hash: string;
  expires_at: Date;
  revoked_at: Date | null;
  order_revision: number;
  generated_at: Date;
  order_number?: string;
}

interface OrderReceiptData extends ReceiptPdfData {
  shopId: string;
  orderId: string;
}

@Injectable()
export class ReceiptService {
  constructor(
    private readonly database: DataSource,
    private readonly storage: StorageService,
    private readonly pdf: ReceiptPdfAdapter,
  ) {}

  generate(shopId: string, orderId: string) {
    return this.publish(shopId, orderId, false);
  }

  regenerate(shopId: string, orderId: string) {
    return this.publish(shopId, orderId, false);
  }

  reissue(shopId: string, orderId: string) {
    return this.publish(shopId, orderId, true);
  }

  async metadata(shopId: string, orderId: string) {
    const rows = await this.database.query<ReceiptRow[]>(
      `SELECT r.id,r.shop_id,r.order_id,r.file_path,r.share_token_hash,r.expires_at,
              r.revoked_at,r.order_revision,r.generated_at,o.order_number
       FROM receipts r JOIN orders o ON o.id=r.order_id AND o.shop_id=r.shop_id
       WHERE r.shop_id=$1 AND r.order_id=$2`,
      [shopId, orderId],
    );
    const receipt = rows[0];
    if (!receipt) throw new NotFoundException('Receipt not found');
    return this.metadataView(receipt);
  }

  async revoke(shopId: string, orderId: string) {
    const result = await this.database.query<ReceiptRow[]>(
      `UPDATE receipts SET revoked_at=now(),updated_at=now()
       WHERE shop_id=$1 AND order_id=$2 AND revoked_at IS NULL
       RETURNING id,shop_id,order_id,file_path,share_token_hash,expires_at,revoked_at,order_revision,generated_at`,
      [shopId, orderId],
    );
    if (!result[0]) throw new NotFoundException('Active receipt not found');
    await this.storage.remove(result[0].file_path).catch(() => undefined);
    return this.metadataView(result[0]);
  }

  async publicPdf(token: string) {
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(token))
      throw new NotFoundException('Receipt not found');
    const tokenHash = this.hash(token);
    const rows = await this.database.query<ReceiptRow[]>(
      `SELECT r.id,r.shop_id,r.order_id,r.file_path,r.share_token_hash,r.expires_at,
              r.revoked_at,r.order_revision,r.generated_at,o.order_number
       FROM receipts r JOIN orders o ON o.id=r.order_id AND o.shop_id=r.shop_id
       WHERE r.share_token_hash=$1 AND r.revoked_at IS NULL AND r.expires_at>now()`,
      [tokenHash],
    );
    const receipt = rows[0];
    if (!receipt) throw new NotFoundException('Receipt not found');
    return {
      bytes: await this.storage.read(receipt.file_path),
      orderNumber: receipt.order_number ?? receipt.order_id,
    };
  }

  private async publish(
    shopId: string,
    orderId: string,
    forceNewToken: boolean,
  ) {
    let writtenPath: string | null = null;
    let oldPath: string | null = null;
    try {
      const result = await this.database.transaction(async (manager) => {
        const data = await this.loadOrder(manager, shopId, orderId);
        const priorRows = await manager.query<ReceiptRow[]>(
          'SELECT id,shop_id,order_id,file_path,share_token_hash,expires_at,revoked_at,order_revision,generated_at FROM receipts WHERE shop_id=$1 AND order_id=$2 FOR UPDATE',
          [shopId, orderId],
        );
        const prior = priorRows[0];
        const priorLinkActive =
          prior && !prior.revoked_at && new Date(prior.expires_at) > new Date();
        const issueNewToken = forceNewToken || !priorLinkActive;
        const token = issueNewToken
          ? randomBytes(32).toString('base64url')
          : null;
        const shareTokenHash = token
          ? this.hash(token)
          : (prior?.share_token_hash ?? '');
        const logo = data.logoPath
          ? await this.storage.read(data.logoPath).catch(() => null)
          : null;
        const pdfBytes = await this.pdf.generate({ ...data, logo });
        writtenPath = await this.storage.write({
          ownerId: shopId,
          resourceId: orderId,
          bytes: pdfBytes,
          extension: 'pdf',
          visibility: StorageVisibility.Private,
        });
        oldPath = prior?.file_path ?? null;
        const expiresAt = issueNewToken
          ? new Date(Date.now() + RECEIPT_TTL_DAYS * 24 * 60 * 60 * 1000)
          : (prior?.expires_at ?? new Date());
        if (prior) {
          await manager.query(
            `UPDATE receipts SET file_path=$3,share_token_hash=$4,expires_at=$5,
             revoked_at=NULL,order_revision=$6,generated_at=now(),updated_at=now()
             WHERE id=$1 AND shop_id=$2`,
            [
              prior.id,
              shopId,
              writtenPath,
              shareTokenHash,
              expiresAt,
              data.revision,
            ],
          );
        } else {
          await manager.query(
            `INSERT INTO receipts (shop_id,order_id,file_path,share_token_hash,expires_at,order_revision,generated_at)
             VALUES ($1,$2,$3,$4,$5,$6,now())`,
            [
              shopId,
              orderId,
              writtenPath,
              shareTokenHash,
              expiresAt,
              data.revision,
            ],
          );
        }
        return {
          token,
          expiresAt,
          orderRevision: data.revision,
          generatedAt: new Date(),
          orderNumber: data.orderNumber,
          revokedAt: null,
          shareUrl: token ? `/api/v1/public/receipts/${token}` : null,
        };
      });
      if (oldPath && oldPath !== writtenPath)
        await this.storage.remove(oldPath).catch(() => undefined);
      return result;
    } catch (error) {
      if (writtenPath)
        await this.storage.remove(writtenPath).catch(() => undefined);
      throw error;
    }
  }

  private async loadOrder(
    manager: EntityManager,
    shopId: string,
    orderId: string,
  ): Promise<OrderReceiptData & { logoPath: string | null }> {
    const orders = await manager.query<
      (OrderReceiptData & { logo_path: string | null })[]
    >(
      `SELECT o.id AS "orderId",o.shop_id AS "shopId",o.order_number AS "orderNumber",
              o.created_at AS "createdAt",o.customer_name AS "customerName",
              o.customer_phone AS "customerPhone",o.address,o.subtotal_minor AS "subtotalMinor",
              o.total_minor AS "totalMinor",o.payment_method AS "paymentMethod",
              o.payment_status AS "paymentStatus",o.status,o.estimated_minutes_effective AS "estimatedMinutes",
              o.revision,s.name AS "shopName",s.owner_name AS "ownerName",s.phone AS "shopPhone",
              s.address AS "shopAddress",s.logo_path
       FROM orders o JOIN shops s ON s.id=o.shop_id
       WHERE o.id=$1 AND o.shop_id=$2 AND s.deleted_at IS NULL
       FOR UPDATE OF o`,
      [orderId, shopId],
    );
    const order = orders[0];
    if (!order) throw new NotFoundException('Order not found');
    const itemRows = await manager.query<
      {
        name: string;
        quantity: number;
        unit_price_minor: number;
        line_total_minor: number;
      }[]
    >(
      'SELECT name,quantity,unit_price_minor,line_total_minor FROM order_items WHERE shop_id=$1 AND order_id=$2 ORDER BY created_at,id',
      [shopId, orderId],
    );
    if (!itemRows.length)
      throw new BadRequestException('Order has no receipt items');
    return {
      ...order,
      logoPath: order.logo_path,
      items: itemRows.map((item) => ({
        name: item.name,
        quantity: item.quantity,
        unitPriceMinor: item.unit_price_minor,
        lineTotalMinor: item.line_total_minor,
      })),
      logo: null,
    };
  }

  private metadataView(receipt: ReceiptRow) {
    return {
      id: receipt.id,
      orderId: receipt.order_id,
      orderNumber: receipt.order_number,
      orderRevision: receipt.order_revision,
      generatedAt: receipt.generated_at,
      expiresAt: receipt.expires_at,
      revokedAt: receipt.revoked_at,
      active: !receipt.revoked_at && new Date(receipt.expires_at) > new Date(),
    };
  }

  private hash(token: string) {
    return createHash('sha256').update(token).digest('hex');
  }
}

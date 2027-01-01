import { OnlineStock } from '../inventory/online-stock';
import { Optional } from '@nestjs/common';
import { retryWriteConflict } from '../../core/database/transaction-context';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaClient, Prisma } from '@prisma/client';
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
    private readonly database: PrismaClient,
    private readonly storage: StorageService,
    private readonly pdf: ReceiptPdfAdapter,
    @Optional() private readonly stock?: OnlineStock,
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
    const receipt = await this.database.receipts.findFirst({
      where: { shop_id: shopId, order_id: orderId },
      include: { orders: { select: { order_number: true } } },
    });
    if (!receipt) throw new NotFoundException('Receipt not found');
    return this.metadataView({
      ...receipt,
      order_number: receipt.orders.order_number,
    });
  }

  async revoke(shopId: string, orderId: string) {
    const result = await this.database.receipts.updateManyAndReturn({
      where: { shop_id: shopId, order_id: orderId, revoked_at: null },
      data: { revoked_at: new Date() },
    });
    if (!result[0]) throw new NotFoundException('Active receipt not found');
    await this.storage.remove(result[0].file_path).catch(() => undefined);
    return this.metadataView(result[0]);
  }

  async publicPdf(token: string) {
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(token))
      throw new NotFoundException('Receipt not found');
    const tokenHash = this.hash(token);
    const receipt = await this.database.receipts.findFirst({
      where: {
        share_token_hash: tokenHash,
        revoked_at: null,
        expires_at: { gt: new Date() },
      },
      include: { orders: { select: { order_number: true } } },
    });
    if (!receipt) throw new NotFoundException('Receipt not found');
    return {
      bytes: await this.storage.read(receipt.file_path),
      orderNumber: receipt.orders.order_number,
    };
  }

  private async publish(
    shopId: string,
    orderId: string,
    forceNewToken: boolean,
  ) {
    return retryWriteConflict(async () => {
      let writtenPath: string | null = null;
      let oldPath: string | null = null;
      try {
        const result = await this.database.$transaction(
          async (manager) => {
            const data = await this.loadOrder(manager, shopId, orderId);
            const prior = await manager.receipts.findFirst({
              where: { shop_id: shopId, order_id: orderId },
            });
            const priorLinkActive =
              prior &&
              !prior.revoked_at &&
              new Date(prior.expires_at) > new Date();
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
            const values = {
              file_path: writtenPath,
              share_token_hash: shareTokenHash,
              expires_at: expiresAt,
              revoked_at: null,
              order_revision: data.revision,
              generated_at: new Date(),
            };
            await manager.receipts.upsert({
              where: { order_id: orderId },
              create: { shop_id: shopId, order_id: orderId, ...values },
              update: values,
            });
            return {
              token,
              expiresAt,
              orderRevision: data.revision,
              generatedAt: new Date(),
              orderNumber: data.orderNumber,
              revokedAt: null,
              shareUrl: token ? `/api/v1/public/receipts/${token}` : null,
            };
          },
          { isolationLevel: 'Serializable' },
        );
        if (oldPath && oldPath !== writtenPath)
          await this.storage.remove(oldPath).catch(() => undefined);
        return result;
      } catch (error) {
        if (writtenPath)
          await this.storage.remove(writtenPath).catch(() => undefined);
        throw error;
      }
    });
  }

  private async loadOrder(
    manager: Prisma.TransactionClient,
    shopId: string,
    orderId: string,
  ): Promise<OrderReceiptData & { logoPath: string | null }> {
    const order = await manager.orders.findFirst({
      where: { id: orderId, shop_id: shopId, shops: { deletedAt: null } },
      include: {
        shops: true,
        order_items: { orderBy: [{ created_at: 'asc' }, { id: 'asc' }] },
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    const itemRows = order.order_items;
    const units = new Map(
      (await this.stock?.lines(shopId, orderId, manager))?.map((line) => [
        line.productId,
        line.unit,
      ]),
    );
    if (!itemRows.length)
      throw new BadRequestException('Order has no receipt items');
    return {
      shopId,
      orderId,
      orderNumber: order.order_number,
      createdAt: order.created_at,
      customerName: order.customer_name,
      customerPhone: order.customer_phone,
      address: order.address,
      subtotalMinor: order.subtotal_minor,
      totalMinor: order.total_minor,
      paymentMethod: order.payment_method,
      paymentStatus: order.payment_status,
      status: order.status,
      estimatedMinutes: order.estimated_minutes_effective,
      revision: order.revision,
      shopName: order.shops.name,
      ownerName: order.shops.ownerName,
      shopPhone: order.shops.phone,
      shopAddress: order.shops.address,
      logoPath: order.shops.logoPath,
      items: itemRows.map((item) => ({
        name: item.name,
        quantity: item.quantity,
        unit: units.get(String(item.product_id)),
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

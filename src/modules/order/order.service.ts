import { KitchenService } from '../kitchen/kitchen.service';
import { PosService } from '../pos/pos.service';
import { OnlineStock, type WastePart } from '../inventory/online-stock';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  PayloadTooLargeException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { normalizePhone } from '../../common/utils/phone';
import { BlockedNumberService } from '../blocked-number/blocked-number.service';
import {
  CustomerService,
  type CustomerIdentity,
} from '../customer/customer.service';
import type { TransactionContext } from '../../core/database/transaction-context';
import { ShareLinkService } from '../../core/storage/share-link.service';
import {
  StorageService,
  StorageVisibility,
} from '../../core/storage/storage.service';
import { RealtimeService } from '../../core/realtime/realtime.service';
import {
  ORDER_LIMITS,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
} from './order.constants';
import { OrderRepository, type CheckoutUploadRecord } from './order.repository';
import { orderPage, orderView } from './order-view';
import { whatsappUrl } from './whatsapp-url';
import { priceCheckout } from './checkout-pricing';
import type { CheckoutDto } from './dto/checkout.dto';
import type { ListOrdersDto } from './dto/list-orders.dto';
import { ShopFeatureService } from '../shop-feature/shop-feature.service';
import { RegisterService } from '../register/register.service';
import type { RecordOrderPaymentDto } from './dto/payment-transition.dto';

interface CanonicalCheckout {
  items: CheckoutDto['items'];
  paymentMethod: PaymentMethod;
  fulfillmentMode: 'delivery' | 'takeaway';
  paymentProofUploadId: string | null;
  phone: string;
  name: string;
  address: string | null;
  notes: string | null;
  customerId: string | null;
}

export function resolvePublicApiUrl(
  configuredApiUrl?: string,
  renderExternalUrl?: string,
) {
  const base = (
    configuredApiUrl ||
    renderExternalUrl ||
    'http://localhost:3001/api/v1'
  ).replace(/\/+$/, '');
  return base.endsWith('/api/v1') ? base : `${base}/api/v1`;
}

@Injectable()
export class OrderService {
  private readonly apiUrl: string;

  constructor(
    private readonly repository: OrderRepository,
    private readonly customers: CustomerService,
    private readonly blocked: BlockedNumberService,
    private readonly storage: StorageService,
    private readonly shareLinks: ShareLinkService,
    private readonly config: ConfigService,
    private readonly realtime: RealtimeService,
    @Optional() private readonly shopFeatures?: ShopFeatureService,
    @Optional() private readonly stock?: OnlineStock,
    @Optional() private readonly pos?: PosService,
    @Optional() private readonly kitchen?: KitchenService,
    @Optional() private readonly register?: RegisterService,
  ) {
    this.apiUrl = resolvePublicApiUrl(
      config.get<string>('PUBLIC_API_URL'),
      config.get<string>('RENDER_EXTERNAL_URL'),
    );
  }

  async uploadProof(
    slug: string,
    rawPhone: string,
    _name: string | undefined,
    file: { buffer: Buffer; mimetype: string; size: number } | undefined,
    identity?: CustomerIdentity,
  ) {
    if (!file?.buffer?.length)
      throw new BadRequestException('A payment proof image is required');
    if (file.size > 5 * 1024 * 1024)
      throw new PayloadTooLargeException(
        'Payment proof must be 5 MB or smaller',
      );
    const extension = this.imageExtension(file.buffer, file.mimetype);
    const phone = normalizePhone(rawPhone);
    const shopId = await this.shopIdForSlug(slug);
    await this.assertOnlineOrders(shopId);
    const writtenPath = await this.storage.write({
      ownerId: shopId,
      bytes: file.buffer,
      extension,
      visibility: StorageVisibility.Private,
    });
    try {
      return await this.repository.transaction(async (context) => {
        const shop = await this.repository.shopBySlug(slug, context.manager);
        if (!shop || shop.status !== 'approved') throw this.shopUnavailable();
        await this.blocked.assertNotBlocked(shop.id, phone, context);
        let customerId: string | null = null;
        if (identity) {
          if (identity.shopId !== shop.id)
            throw new ForbiddenException(
              'Customer session belongs to another shop',
            );
          const customer = await this.customers.customerForOrder(
            shop.id,
            identity.customerId,
            context,
          );
          if (!customer || customer.phone_e164 !== phone)
            throw new ForbiddenException(
              'Payment proof phone must match the customer account',
            );
          customerId = identity.customerId;
        }
        const upload = await this.repository.createUpload(
          { shopId: shop.id, phone, customerId, filePath: writtenPath },
          context,
        );
        return { uploadId: upload.id, expiresAt: upload.expires_at };
      });
    } catch (error) {
      await this.storage.remove(writtenPath).catch(() => undefined);
      throw error;
    }
  }

  async checkout(
    slug: string,
    idempotencyKey: string,
    input: CheckoutDto,
    identity?: CustomerIdentity,
  ) {
    if (idempotencyKey.length < 8 || idempotencyKey.length > 128)
      throw new BadRequestException(
        'Idempotency-Key must contain 8 to 128 characters',
      );
    return this.repository.transaction(async (context) => {
      const shop = await this.repository.shopBySlug(slug, context.manager);
      if (!shop) throw new NotFoundException('Shop not found');
      if (shop.status !== 'approved') throw this.shopUnavailable();
      await this.assertOnlineOrders(shop.id);
      const canonical = await this.canonicalize(
        input,
        shop.id,
        shop.business_model_key,
        identity,
        context,
      );
      await this.blocked.assertNotBlocked(shop.id, canonical.phone, context);
      const keyHash = createHash('sha256')
        .update(shop.id)
        .update(':')
        .update(idempotencyKey)
        .digest('hex');
      const fingerprint = createHash('sha256')
        .update(JSON.stringify(canonical))
        .digest('hex');
      const reservation = await this.repository.reserveIdempotency(
        shop.id,
        keyHash,
        fingerprint,
        context,
      );
      if (reservation.request_fingerprint !== fingerprint)
        throw new ConflictException(
          'This idempotency key was used for a different checkout',
        );
      if (typeof reservation.result_ciphertext === 'string')
        return this.decryptResult(reservation.result_ciphertext);

      const productIds = canonical.items.map((item) => item.productId);
      if (new Set(productIds).size !== productIds.length)
        throw new BadRequestException('Each product may appear only once');
      const products = await this.repository.products(
        shop.id,
        productIds,
        context.manager,
      );
      const config = await this.stock?.config(
        shop.id,
        productIds,
        context.manager,
      );
      const { lineItems, subtotalMinor, estimateMinutes } = priceCheckout(
        canonical.items,
        products,
        config,
      );
      let upload: CheckoutUploadRecord | undefined;
      if (canonical.paymentMethod === PaymentMethod.Online) {
        if (!canonical.paymentProofUploadId)
          throw new BadRequestException(
            'Online payment requires an uploaded payment proof',
          );
        upload = await this.repository.uploadForClaim(
          shop.id,
          canonical.paymentProofUploadId,
          context,
        );
        this.assertUploadMatches(upload, canonical);
      } else if (canonical.paymentProofUploadId) {
        throw new BadRequestException(
          'Cash on delivery does not accept a payment proof',
        );
      }

      const guestToken = identity
        ? null
        : randomBytes(32).toString('base64url');
      const guestTokenHash = guestToken ? this.hashToken(guestToken) : null;
      const guestExpiresAt = guestToken
        ? new Date(
            Date.now() + ORDER_LIMITS.guestCredentialDays * 24 * 60 * 60 * 1000,
          )
        : null;
      const orderNumber = await this.repository.nextOrderNumber(
        shop.id,
        context,
      );
      const paymentStatus = upload
        ? PaymentStatus.AwaitingConfirmation
        : PaymentStatus.Unpaid;
      const order = await this.repository.createOrder(
        {
          shopId: shop.id,
          orderNumber,
          customerId: canonical.customerId,
          customerName: canonical.name,
          customerPhone: canonical.phone,
          address: canonical.address,
          notes: canonical.notes,
          fulfillmentMode: canonical.fulfillmentMode,
          paymentMethod: canonical.paymentMethod,
          paymentStatus,
          subtotalMinor,
          estimateMinutes,
          guestTokenHash,
          guestTokenExpiresAt: guestExpiresAt,
        },
        context,
      );
      const stockLineItems: Array<
        (typeof lineItems)[number] & { sourceLineId: string }
      > = [];
      for (const item of lineItems) {
        const savedItem = await this.repository.createOrderItem(
          {
            shopId: shop.id,
            orderId: String(order.id),
            productId: item.product.id,
            name: item.product.name,
            unitPriceMinor: item.product.price_minor,
            quantity: item.quantity,
            prepTimeMinutes: item.product.prep_time_minutes,
            lineTotalMinor: item.lineTotalMinor,
          },
          context,
        );
        stockLineItems.push({
          ...item,
          sourceLineId: savedItem?.id ? String(savedItem.id) : '',
        });
      }
      if (config)
        await this.stock?.reserve(
          context.manager,
          shop.id,
          String(order.id),
          stockLineItems,
          config,
        );
      if (!identity)
        await this.customers.recordOrderCustomer(
          shop.id,
          canonical.phone,
          canonical.name,
          context,
        );
      if (upload)
        await this.repository.claimUpload(upload.id, String(order.id), context);
      await this.repository.audit(
        {
          shopId: shop.id,
          actorType: identity ? 'customer' : 'guest',
          actorId: identity?.customerId ?? null,
          action: 'order.created',
          entityType: 'order',
          entityId: String(order.id),
          after: { orderNumber, paymentStatus, totalMinor: subtotalMinor },
        },
        context,
      );
      if (upload)
        await this.repository.audit(
          {
            shopId: shop.id,
            actorType: identity ? 'customer' : 'guest',
            actorId: identity?.customerId ?? null,
            action: 'payment.awaiting_confirmation',
            entityType: 'order',
            entityId: String(order.id),
            after: { paymentStatus },
          },
          context,
        );

      context.afterCommit?.(() =>
        this.realtime.publish('order.created', {
          shopId: shop.id,
          orderId: String(order.id),
          status: OrderStatus.Pending,
          paymentStatus,
          revision: 1,
          toneId: shop.notification_tone_id,
        }),
      );

      const proofUrl = upload ? this.proofUrl(upload.file_path) : null;
      const result = {
        orderId: String(order.id),
        orderNumber,
        fulfillmentMode: canonical.fulfillmentMode,
        pickupToken: null,
        pickupBusinessDate: null,
        pickupStatus: null,
        status: OrderStatus.Pending,
        paymentStatus,
        subtotalMinor,
        totalMinor: subtotalMinor,
        estimatedMinutes: estimateMinutes,
        guestAccessToken: guestToken,
        guestAccessExpiresAt: guestExpiresAt?.toISOString() ?? null,
        paymentProofUrl: proofUrl,
        whatsappUrl: whatsappUrl(shop.whatsapp_number, {
          orderNumber,
          name: canonical.name,
          phone: canonical.phone,
          paymentMethod: canonical.paymentMethod,
          lines: lineItems.map(({ product, quantity }) => ({
            name: product.name,
            unit: config?.get(product.id)?.unit,
            quantity,
          })),
          totalMinor: subtotalMinor,
          proofUrl,
        }),
      };
      await this.repository.saveIdempotencyResult(
        shop.id,
        keyHash,
        String(order.id),
        this.encryptResult(result),
        context,
      );
      return result;
    });
  }

  async listOrders(shopId: string, query: ListOrdersDto) {
    const from = query.from ? this.dayBoundary(query.from, false) : undefined;
    const to = query.to ? this.dayBoundary(query.to, true) : undefined;
    const result = await this.repository.shopOrders({
      shopId,
      page: query.page,
      limit: query.limit,
      status: query.status,
      paymentStatus: query.paymentStatus,
      search: query.search?.trim(),
      from,
      to,
    });
    return orderPage(result, query.page, query.limit);
  }

  async getShopOrder(shopId: string, orderId: string) {
    const order = await this.repository.getOrder(shopId, orderId);
    if (!order) throw new NotFoundException('Order not found');
    return {
      ...(await this.detailView(shopId, order)),
      ...((order.status as OrderStatus) === OrderStatus.InProgress
        ? {
            stockParts: ((await this.stock?.parts(shopId, orderId)) ?? []).map(
              ({ sourceLineId, productId, itemId, name, unit, quantity }) => ({
                sourceLineId,
                productId,
                itemId,
                name,
                unit,
                quantity,
              }),
            ),
          }
        : {}),
    };
  }

  async expireReservation() {
    if (!this.stock) return false;
    const stock = this.stock;
    return this.repository.transaction(async (context) => {
      const tx = context.manager;
      const [row] = await tx.$queryRaw<
        {
          shopId: string;
          orderId: string;
          payment: PaymentStatus;
          recordedMinor: number;
          revision: number;
        }[]
      >`
        SELECT o.shop_id AS "shopId",o.id AS "orderId",o.payment_status AS payment,o.revision,
          coalesce((SELECT sum(p.amount_minor) FROM order_payments p
            WHERE p.shop_id=o.shop_id AND p.order_id=o.id),0)::int AS "recordedMinor"
        FROM online_stock h JOIN orders o ON o.id=h.order_id AND o.shop_id=h.shop_id
        WHERE h.state='held' AND h.expires_at<=now() AND o.status='pending'
        ORDER BY h.expires_at LIMIT 1 FOR UPDATE OF o,h SKIP LOCKED`;
      if (!row) return false;
      const { shopId, orderId, payment } = row;
      const hasPartialPayment = Number(row.recordedMinor ?? 0) > 0;
      const review =
        payment === PaymentStatus.AwaitingConfirmation || hasPartialPayment;
      if (review || payment === PaymentStatus.Confirmed) {
        await tx.$executeRaw`UPDATE online_stock SET expires_at=NULL,review_alerted_at=CASE WHEN ${review} THEN now() END WHERE shop_id=${shopId}::uuid AND order_id=${orderId}::uuid`;
        if (!review) return true;
      } else {
        const reason = 'Stock reservation expired';
        await stock.transition(
          tx,
          shopId,
          orderId,
          OrderStatus.Rejected,
          null,
          [],
          reason,
        );
        await this.repository.updateOrder(
          shopId,
          orderId,
          {
            status: OrderStatus.Rejected,
            rejection_reason: reason,
            rejected_at: new Date(),
          },
          context,
        );
      }
      await this.repository.audit(
        {
          shopId,
          actorId: null,
          actorType: 'system',
          action: review
            ? 'payment.review_overdue'
            : 'order.reservation_expired',
          entityType: 'order',
          entityId: orderId,
        },
        context,
      );
      const toneId = await this.repository.toneForShop(shopId, tx);
      context.afterCommit?.(() =>
        this.realtime.publish(
          review ? 'order.review_overdue' : 'order.updated',
          {
            shopId,
            orderId,
            toneId,
            status: review ? 'pending' : 'rejected',
            paymentStatus: payment,
            revision: Number(row.revision) + (review ? 0 : 1),
          },
        ),
      );
      return true;
    });
  }

  async transitionOrder(
    shopId: string,
    orderId: string,
    next: OrderStatus,
    rejectionReason: string | undefined,
    actorId: string,
    waste?: WastePart[],
  ) {
    return this.repository.transaction(async (context) => {
      const order = await this.repository.getOrder(
        shopId,
        orderId,
        context.manager,
      );
      if (!order) throw new NotFoundException('Order not found');
      const current = String(order.status) as OrderStatus;
      const allowed =
        (current === OrderStatus.Pending &&
          [OrderStatus.InProgress, OrderStatus.Rejected].includes(next)) ||
        (current === OrderStatus.InProgress &&
          [OrderStatus.Done, OrderStatus.Rejected].includes(next));
      if (!allowed)
        throw new ConflictException('Order status transition is not allowed');
      if (next === OrderStatus.Rejected && !rejectionReason?.trim())
        throw new BadRequestException('A rejection reason is required');
      if (
        waste?.length &&
        (current !== OrderStatus.InProgress || next !== OrderStatus.Rejected)
      )
        throw new BadRequestException(
          'Wastage requires an accepted order being rejected',
        );
      const kitchenEnabled =
        this.kitchen &&
        next === OrderStatus.InProgress &&
        (await this.shopFeatures?.kitchenEnabled(shopId, context.manager));
      if (kitchenEnabled && this.kitchen) {
        const requirement = await this.kitchen.paymentRequirement(
          shopId,
          'online',
          Number(order.total_minor),
          context.manager,
        );
        const [paymentBalance] = await context.manager.$queryRaw<
          Array<{ paid_minor: number }>
        >`SELECT coalesce(sum(amount_minor),0)::int AS paid_minor
          FROM order_payments WHERE shop_id=${shopId}::uuid AND order_id=${orderId}::uuid`;
        const recordedMinor = Number(paymentBalance?.paid_minor ?? 0);
        const paidMinor =
          String(order.payment_status) === String(PaymentStatus.Confirmed) &&
          recordedMinor === 0
            ? Number(order.total_minor)
            : recordedMinor;
        if (
          requirement.configured &&
          paidMinor < requirement.requiredAdvanceMinor
        )
          throw new ConflictException(
            'Required payment must be confirmed before preparation',
          );
      }
      await this.stock?.transition(
        context.manager,
        shopId,
        orderId,
        next,
        actorId,
        waste,
        rejectionReason,
      );
      const fields: Record<string, unknown> = { status: next };
      let pickupTokenEvent: Record<string, unknown> | undefined;
      if (next === OrderStatus.InProgress) {
        fields.accepted_at = new Date();
        if (order.fulfillment_mode === 'takeaway' && !order.pickup_token) {
          const pickup = await this.repository.nextPickupToken(shopId, context);
          fields.pickup_token = pickup.token;
          fields.pickup_business_date = pickup.businessDate;
          fields.pickup_number = pickup.number;
          fields.pickup_status = 'waiting';
          pickupTokenEvent = {
            pickupToken: pickup.token,
            pickupBusinessDate: pickup.businessDate,
            pickupStatus: 'waiting',
          };
        }
      }
      if (next === OrderStatus.Done) fields.completed_at = new Date();
      if (next === OrderStatus.Rejected) {
        fields.rejected_at = new Date();
        fields.rejection_reason = rejectionReason!.trim();
        if (order.pickup_token) fields.pickup_status = 'cancelled';
      }
      await this.repository.updateOrder(shopId, orderId, fields, context);
      if (kitchenEnabled && this.kitchen) {
        const ticket = await this.kitchen.enqueueOnlineOrder(
          shopId,
          orderId,
          actorId,
          context.manager,
        );
        context.afterCommit?.(() =>
          this.realtime.publish('kitchen.ticket.updated', {
            shopId,
            ticketId: ticket.ticketId,
            state: ticket.state,
            toneId: null,
          }),
        );
      }
      if (
        this.kitchen &&
        current === OrderStatus.InProgress &&
        next === OrderStatus.Rejected
      ) {
        const items = await this.repository.orderItems(
          shopId,
          orderId,
          context.manager,
        );
        if (items.length) {
          const result = await this.kitchen.cancelSourceItems(
            shopId,
            'online',
            orderId,
            items.map((item) => item.id),
            rejectionReason!.trim(),
            actorId,
            context.manager,
          );
          if (result.cancelledItemCount)
            context.afterCommit?.(() =>
              this.realtime.publish('kitchen.ticket.updated', {
                shopId,
                state: 'cancelled',
                toneId: null,
              }),
            );
        }
      }
      if (next === OrderStatus.Done) {
        await this.pos?.recordOnlineCompletion({
          shopId,
          orderId,
          actorId,
          transaction: context.manager,
          lines: await this.stock?.lines(shopId, orderId, context.manager),
        });
      }
      await this.repository.audit(
        {
          shopId,
          actorType: 'user',
          actorId,
          action: 'order.status_changed',
          entityType: 'order',
          entityId: orderId,
          before: { status: current },
          after: {
            status: next,
            rejectionReason: fields.rejection_reason ?? null,
          },
        },
        context,
      );
      if (pickupTokenEvent)
        await this.repository.audit(
          {
            shopId,
            actorType: 'user',
            actorId,
            action: 'order.pickup_token_issued',
            entityType: 'order',
            entityId: orderId,
            after: pickupTokenEvent,
          },
          context,
        );
      const updated = await this.repository.getOrder(
        shopId,
        orderId,
        context.manager,
      );
      if (!updated) throw new NotFoundException('Order not found');
      const toneId = await this.repository.toneForShop(shopId, context.manager);
      context.afterCommit?.(() =>
        this.realtime.publish('order.updated', {
          shopId,
          orderId,
          status: next,
          paymentStatus: String(updated.payment_status),
          revision: Number(updated.revision),
          toneId,
        }),
      );
      return {
        ...(await this.detailView(shopId, updated, context)),
        paymentUnconfirmed:
          (updated.payment_method as PaymentMethod) === PaymentMethod.Online &&
          (updated.payment_status as PaymentStatus) !== PaymentStatus.Confirmed,
      };
    });
  }

  async setEstimate(
    shopId: string,
    orderId: string,
    minutes: number | null,
    actorId: string,
  ) {
    return this.repository.transaction(async (context) => {
      const order = await this.repository.getOrder(
        shopId,
        orderId,
        context.manager,
      );
      if (!order) throw new NotFoundException('Order not found');
      if (
        [OrderStatus.Done, OrderStatus.Rejected].includes(
          order.status as OrderStatus,
        )
      )
        throw new ConflictException(
          'Completed orders cannot change their estimate',
        );
      const effective = minutes ?? Number(order.estimated_minutes_auto);
      await this.repository.updateOrder(
        shopId,
        orderId,
        {
          estimated_minutes_effective: effective,
          estimated_overridden: minutes !== null,
        },
        context,
      );
      await this.repository.audit(
        {
          shopId,
          actorType: 'user',
          actorId,
          action:
            minutes === null
              ? 'order.estimate_reset'
              : 'order.estimate_overridden',
          entityType: 'order',
          entityId: orderId,
          before: {
            estimatedMinutes: order.estimated_minutes_effective,
            overridden: order.estimated_overridden,
          },
          after: { estimatedMinutes: effective, overridden: minutes !== null },
        },
        context,
      );
      const updated = await this.repository.getOrder(
        shopId,
        orderId,
        context.manager,
      );
      if (!updated) throw new NotFoundException('Order not found');
      const toneId = await this.repository.toneForShop(shopId, context.manager);
      context.afterCommit?.(() =>
        this.realtime.publish('order.updated', {
          shopId,
          orderId,
          status: String(updated.status),
          paymentStatus: String(updated.payment_status),
          revision: Number(updated.revision),
          toneId,
        }),
      );
      return this.detailView(shopId, updated, context);
    });
  }

  async transitionPickupStatus(
    shopId: string,
    orderId: string,
    pickupStatus: 'ready' | 'collected',
    actorId: string,
  ) {
    return this.repository.transaction(async (context) => {
      const order = await this.repository.getOrder(
        shopId,
        orderId,
        context.manager,
      );
      if (!order) throw new NotFoundException('Order not found');
      if (order.fulfillment_mode !== 'takeaway' || !order.pickup_token)
        throw new ConflictException('This order has no pickup token');
      const currentPickupStatus = String(order.pickup_status);
      if (currentPickupStatus === pickupStatus)
        return this.detailView(shopId, order, context);
      const orderStatus = String(order.status);
      const prepared = orderStatus === 'in_progress' || orderStatus === 'done';
      const allowed =
        prepared &&
        ((currentPickupStatus === 'waiting' && pickupStatus === 'ready') ||
          (currentPickupStatus === 'ready' && pickupStatus === 'collected'));
      if (!allowed)
        throw new ConflictException(
          'Pickup status transition is not allowed for this order',
        );
      await this.repository.updateOrder(
        shopId,
        orderId,
        { pickup_status: pickupStatus },
        context,
      );
      await this.repository.audit(
        {
          shopId,
          actorType: 'user',
          actorId,
          action: 'order.pickup_status_changed',
          entityType: 'order',
          entityId: orderId,
          before: { pickupStatus: currentPickupStatus },
          after: { pickupStatus },
        },
        context,
      );
      const updated = await this.repository.getOrder(
        shopId,
        orderId,
        context.manager,
      );
      if (!updated) throw new NotFoundException('Order not found');
      const toneId = await this.repository.toneForShop(shopId, context.manager);
      context.afterCommit?.(() =>
        this.realtime.publish('order.updated', {
          shopId,
          orderId,
          status: String(updated.status),
          paymentStatus: String(updated.payment_status),
          revision: Number(updated.revision),
          pickupStatus,
          toneId,
        }),
      );
      return this.detailView(shopId, updated, context);
    });
  }

  async transitionPayment(
    shopId: string,
    orderId: string,
    action: 'confirm' | 'not_received',
    actorId: string,
  ) {
    return this.repository.transaction(async (context) => {
      const order = await this.repository.getOrder(
        shopId,
        orderId,
        context.manager,
      );
      if (!order) throw new NotFoundException('Order not found');
      const current = String(order.payment_status) as PaymentStatus;
      const next =
        action === 'confirm'
          ? PaymentStatus.Confirmed
          : PaymentStatus.NotReceived;
      const allowed =
        action === 'confirm'
          ? [PaymentStatus.Unpaid, PaymentStatus.AwaitingConfirmation].includes(
              current,
            )
          : current === PaymentStatus.AwaitingConfirmation;
      if (!allowed)
        throw new ConflictException('Payment status transition is not allowed');
      await this.repository.updateOrder(
        shopId,
        orderId,
        { payment_status: next },
        context,
      );
      await this.stock?.paymentChanged(
        context.manager,
        shopId,
        orderId,
        next === PaymentStatus.Confirmed,
      );
      await this.repository.setProofReview(
        shopId,
        orderId,
        action === 'confirm' ? 'accepted' : 'not_received',
        context,
      );
      await this.repository.audit(
        {
          shopId,
          actorType: 'user',
          actorId,
          action: `payment.${next}`,
          entityType: 'order',
          entityId: orderId,
          before: { paymentStatus: current },
          after: { paymentStatus: next },
        },
        context,
      );
      const updated = await this.repository.getOrder(
        shopId,
        orderId,
        context.manager,
      );
      if (!updated) throw new NotFoundException('Order not found');
      const toneId = await this.repository.toneForShop(shopId, context.manager);
      context.afterCommit?.(() =>
        this.realtime.publish('order.payment_updated', {
          shopId,
          orderId,
          status: String(updated.status),
          paymentStatus: next,
          revision: Number(updated.revision),
          toneId,
        }),
      );
      return this.detailView(shopId, updated, context);
    });
  }

  async recordPayment(
    shopId: string,
    orderId: string,
    actorId: string,
    input: RecordOrderPaymentDto,
  ) {
    return this.repository.transaction(async (context) => {
      const tx = context.manager;
      await tx.$queryRaw`SELECT id FROM orders WHERE id=${orderId}::uuid AND shop_id=${shopId}::uuid FOR UPDATE`;
      const order = await this.repository.getOrder(shopId, orderId, tx);
      if (!order) throw new NotFoundException('Order not found');
      if (['done', 'rejected'].includes(String(order.status)))
        throw new ConflictException(
          'Payments cannot be recorded after an order is closed',
        );
      const reference = input.reference.trim().replace(/\s+/g, ' ');
      if (!reference)
        throw new BadRequestException('A payment reference is required');
      const [prior] = await tx.$queryRaw<
        Array<{
          order_id: string;
          amount_minor: number;
          method: string;
          reference: string;
          shift_id: string | null;
        }>
      >`
        SELECT order_id,amount_minor,method,reference,shift_id FROM order_payments
        WHERE shop_id=${shopId}::uuid AND idempotency_key=${input.idempotencyKey} FOR UPDATE`;
      if (prior) {
        if (
          prior.order_id !== orderId ||
          Number(prior.amount_minor) !== input.amountMinor ||
          prior.method !== input.method ||
          prior.reference !== reference ||
          prior.shift_id !== (input.shiftId ?? null)
        )
          throw new ConflictException(
            'Payment idempotency key was used with different details',
          );
        return this.paymentBalance(shopId, orderId, tx);
      }
      const [balance] = await tx.$queryRaw<Array<{ paid_minor: number }>>`
        SELECT coalesce(sum(amount_minor),0)::int AS paid_minor FROM order_payments
        WHERE shop_id=${shopId}::uuid AND order_id=${orderId}::uuid`;
      const recordedMinor = Number(balance?.paid_minor ?? 0);
      const paidMinor =
        String(order.payment_status) === String(PaymentStatus.Confirmed) &&
        recordedMinor === 0
          ? Number(order.total_minor)
          : recordedMinor;
      const totalMinor = Number(order.total_minor);
      if (input.amountMinor > totalMinor - paidMinor)
        throw new ConflictException(
          'Payment would exceed the remaining order balance',
        );
      if (input.method === 'cash' && !input.shiftId)
        throw new BadRequestException(
          'Cash payments require an open register shift',
        );
      await tx.$executeRaw`
        INSERT INTO order_payments(shop_id,order_id,amount_minor,method,reference,idempotency_key,actor_id,shift_id)
        VALUES(${shopId}::uuid,${orderId}::uuid,${input.amountMinor},${input.method},${reference},${input.idempotencyKey},${actorId}::uuid,${input.shiftId ?? null}::uuid)`;
      if (input.method === 'cash') {
        if (!this.register)
          throw new ConflictException(
            'Register payment service is unavailable',
          );
        await this.register.recordSaleCash(context, {
          shopId,
          shiftId: input.shiftId!,
          actorId,
          amountMinor: input.amountMinor,
          sourceReference: `order-payment:${input.idempotencyKey}`,
        });
      }
      const nextPaid = paidMinor + input.amountMinor;
      if (nextPaid === totalMinor)
        await this.repository.updateOrder(
          shopId,
          orderId,
          { payment_status: PaymentStatus.Confirmed },
          context,
        );
      const [actor] = await tx.$queryRaw<
        Array<{ actor_type: 'user' | 'staff' }>
      >`
        SELECT actor_type FROM operational_actors WHERE id=${actorId}::uuid AND shop_id=${shopId}::uuid`;
      if (!actor)
        throw new ForbiddenException(
          'Payment actor does not belong to this shop',
        );
      await this.repository.audit(
        {
          shopId,
          actorType: actor.actor_type,
          actorId,
          action: 'order.payment_recorded',
          entityType: 'order',
          entityId: orderId,
          after: {
            amountMinor: input.amountMinor,
            method: input.method,
            reference,
            paidMinor: nextPaid,
            dueMinor: totalMinor - nextPaid,
          },
        },
        context,
      );
      return {
        orderId,
        totalMinor,
        paidMinor: nextPaid,
        dueMinor: totalMinor - nextPaid,
        paymentStatus:
          nextPaid === totalMinor
            ? PaymentStatus.Confirmed
            : order.payment_status,
      };
    });
  }

  private async paymentBalance(
    shopId: string,
    orderId: string,
    tx: import('@prisma/client').Prisma.TransactionClient,
  ) {
    const order = await this.repository.getOrder(shopId, orderId, tx);
    if (!order) throw new NotFoundException('Order not found');
    const [result] = await tx.$queryRaw<Array<{ paid_minor: number }>>`
      SELECT coalesce(sum(amount_minor),0)::int AS paid_minor FROM order_payments
      WHERE shop_id=${shopId}::uuid AND order_id=${orderId}::uuid`;
    const recordedMinor = Number(result?.paid_minor ?? 0);
    const paidMinor =
      String(order.payment_status) === String(PaymentStatus.Confirmed) &&
      recordedMinor === 0
        ? Number(order.total_minor)
        : recordedMinor;
    return {
      orderId,
      totalMinor: Number(order.total_minor),
      paidMinor,
      dueMinor: Number(order.total_minor) - paidMinor,
      paymentStatus: order.payment_status,
    };
  }

  async attachReplacementProof(
    orderId: string,
    uploadId: string,
    identity: CustomerIdentity | undefined,
    guestToken: string | undefined,
  ) {
    return this.repository.transaction(async (context) => {
      const order = await this.repository.orderById(orderId);
      if (!order) throw new NotFoundException('Order not found');
      const shopId = String(order.shop_id);
      const locked = await this.repository.getOrder(
        shopId,
        orderId,
        context.manager,
      );
      if (!locked) throw new NotFoundException('Order not found');
      this.assertOrderCredential(locked, identity, guestToken);
      if (
        (locked.payment_status as PaymentStatus) !== PaymentStatus.NotReceived
      )
        throw new ConflictException(
          'A replacement proof is only accepted after a proof is marked not received',
        );
      const upload = await this.repository.uploadForClaim(
        shopId,
        uploadId,
        context,
      );
      if (!upload)
        throw new NotFoundException(
          'Payment proof upload not found or already claimed',
        );
      if (
        upload.phone_e164 !== locked.customer_phone ||
        (upload.customer_id &&
          upload.customer_id !== (identity?.customerId ?? null))
      )
        throw new ForbiddenException('Payment proof does not match this order');
      await this.repository.attachUpload(upload.id, orderId, context);
      await this.repository.updateOrder(
        shopId,
        orderId,
        { payment_status: PaymentStatus.AwaitingConfirmation },
        context,
      );
      await this.repository.audit(
        {
          shopId,
          actorType: identity ? 'customer' : 'guest',
          actorId: identity?.customerId ?? null,
          action: 'payment.awaiting_confirmation',
          entityType: 'order',
          entityId: orderId,
          before: { paymentStatus: PaymentStatus.NotReceived },
          after: {
            paymentStatus: PaymentStatus.AwaitingConfirmation,
            uploadId,
          },
        },
        context,
      );
      const toneId = await this.repository.toneForShop(shopId, context.manager);
      context.afterCommit?.(() =>
        this.realtime.publish('order.payment_updated', {
          shopId,
          orderId,
          status: String(locked.status),
          paymentStatus: PaymentStatus.AwaitingConfirmation,
          revision: Number(locked.revision) + 1,
          toneId,
        }),
      );
      return this.getGuestOrCustomerOrder(
        locked,
        identity,
        guestToken,
        context,
      );
    });
  }

  async guestStatus(orderId: string, token: string) {
    const order = await this.repository.orderById(orderId);
    if (!order) throw new NotFoundException('Order not found');
    this.assertOrderCredential(order, undefined, token);
    return this.detailView(String(order.shop_id), order);
  }

  async customerOrderById(identity: CustomerIdentity, orderId: string) {
    const order = await this.repository.orderById(orderId);
    if (
      !order ||
      order.shop_id !== identity.shopId ||
      order.customer_id !== identity.customerId
    )
      throw new NotFoundException('Order not found');
    return this.detailView(identity.shopId, order);
  }

  async customerOrders(
    identity: CustomerIdentity,
    page: number,
    limit: number,
  ) {
    const result = await this.repository.customerOrders(
      identity.shopId,
      identity.customerId,
      page,
      limit,
    );
    return orderPage(result, page, limit);
  }

  async revokeGuestAccess(shopId: string, orderId: string, actorId: string) {
    return this.repository.transaction(async (context) => {
      const order = await this.repository.getOrder(
        shopId,
        orderId,
        context.manager,
      );
      if (!order) throw new NotFoundException('Order not found');
      if (!order.guest_token_hash || order.guest_token_revoked_at)
        throw new ConflictException('Guest access is not active');
      await this.repository.updateOrder(
        shopId,
        orderId,
        { guest_token_revoked_at: new Date() },
        context,
      );
      await this.repository.audit(
        {
          shopId,
          actorType: 'user',
          actorId,
          action: 'order.guest_access_revoked',
          entityType: 'order',
          entityId: orderId,
        },
        context,
      );
      context.afterCommit?.(() => this.realtime.disconnectGuestOrder(orderId));
      return { revoked: true };
    });
  }

  async paymentProof(token: string) {
    const path = this.shareLinks.resolve(token);
    return this.storage.read(path);
  }

  async cleanupAbandonedUploads() {
    const rows = await this.repository.cleanupUploads();
    await Promise.all(
      rows.map((row) =>
        this.storage.remove(row.file_path).catch(() => undefined),
      ),
    );
    return rows.length;
  }

  private async canonicalize(
    input: CheckoutDto,
    shopId: string,
    businessModelKey: string | null,
    identity: CustomerIdentity | undefined,
    context: TransactionContext,
  ): Promise<CanonicalCheckout> {
    let phone: string;
    let name: string;
    let customerId: string | null = null;
    if (identity) {
      if (identity.shopId !== shopId)
        throw new ForbiddenException(
          'Customer session belongs to another shop',
        );
      const customer = await this.customers.customerForOrder(
        shopId,
        identity.customerId,
        context,
      );
      if (!customer)
        throw new UnauthorizedException('Customer session expired');
      phone = customer.phone_e164;
      name = customer.name;
      customerId = identity.customerId;
    } else {
      if (!input.phone || !input.name?.trim())
        throw new BadRequestException(
          'Guest checkout requires a name and phone number',
        );
      phone = normalizePhone(input.phone);
      name = input.name.trim();
    }
    const fulfillmentMode = input.fulfillmentMode ?? 'delivery';
    if (fulfillmentMode === 'takeaway' && businessModelKey !== 'fast_food')
      throw new BadRequestException(
        'Takeaway pickup is only available for Fast Food shops',
      );
    return {
      items: input.items
        .map(({ productId, quantity, amountMinor }) => ({
          productId,
          quantity,
          ...(amountMinor != null ? { amountMinor } : {}),
        }))
        .sort((a, b) => a.productId.localeCompare(b.productId)),
      paymentMethod: input.paymentMethod,
      fulfillmentMode,
      paymentProofUploadId: input.paymentProofUploadId ?? null,
      phone,
      name,
      address:
        fulfillmentMode === 'takeaway' ? null : input.address?.trim() || null,
      notes: input.notes?.trim() || null,
      customerId,
    };
  }

  private assertUploadMatches(
    upload: CheckoutUploadRecord | undefined,
    input: CanonicalCheckout,
  ) {
    if (!upload)
      throw new NotFoundException(
        'Payment proof upload not found or already claimed',
      );
    if (
      upload.phone_e164 !== input.phone ||
      (upload.customer_id && upload.customer_id !== input.customerId)
    )
      throw new ForbiddenException(
        'Payment proof does not match this checkout',
      );
  }

  private async detailView(
    shopId: string,
    order: Record<string, unknown>,
    context?: TransactionContext,
  ) {
    const orderId = String(order.id);
    const lines = await this.stock?.lines(shopId, orderId, context?.manager);
    const units = new Map(lines?.map((line) => [line.productId, line]));
    const items = await this.repository.orderItems(
      shopId,
      orderId,
      context?.manager,
    );
    const proofs = await this.repository.orderProofs(
      shopId,
      orderId,
      context?.manager,
    );
    const recordedMinor = await this.repository.paymentBalance(
      shopId,
      orderId,
      context?.manager,
    );
    const paidMinor =
      String(order.payment_status) === String(PaymentStatus.Confirmed)
        ? Number(order.total_minor)
        : recordedMinor;
    return {
      ...orderView(order),
      paidMinor,
      dueMinor: Math.max(0, Number(order.total_minor) - paidMinor),
      items: items.map((item) => ({
        id: item.id,
        productId: item.product_id,
        unit: units.get(String(item.product_id))?.unit ?? 'piece',
        differenceMinor:
          units.get(String(item.product_id))?.differenceMinor ?? 0,
        name: item.name,
        unitPriceMinor: Number(item.unit_price_minor),
        quantity: Number(item.quantity),
        prepTimeMinutes: Number(item.prep_time_minutes),
        lineTotalMinor: Number(item.line_total_minor),
      })),
      paymentProofs: proofs.map((proof) => ({
        id: proof.id,
        status: proof.review_status,
        createdAt: proof.created_at,
        url: this.proofUrl(String(proof.file_path)),
      })),
    };
  }

  private assertOrderCredential(
    order: Record<string, unknown>,
    identity: CustomerIdentity | undefined,
    token: string | undefined,
  ) {
    if (identity) {
      if (
        identity.shopId === order.shop_id &&
        identity.customerId === order.customer_id
      )
        return;
      throw new NotFoundException('Order not found');
    }
    if (
      typeof token !== 'string' ||
      typeof order.guest_token_hash !== 'string' ||
      order.guest_token_revoked_at ||
      !(order.guest_token_expires_at instanceof Date) ||
      order.guest_token_expires_at <= new Date()
    )
      throw new NotFoundException('Order not found');
    const stored = Buffer.from(order.guest_token_hash, 'hex');
    const actual = Buffer.from(this.hashToken(token), 'hex');
    if (stored.length !== actual.length || !timingSafeEqual(stored, actual))
      throw new NotFoundException('Order not found');
  }

  private async getGuestOrCustomerOrder(
    order: Record<string, unknown>,
    identity: CustomerIdentity | undefined,
    token: string | undefined,
    context: TransactionContext,
  ) {
    this.assertOrderCredential(order, identity, token);
    const updated = await this.repository.getOrder(
      String(order.shop_id),
      String(order.id),
      context.manager,
    );
    if (!updated) throw new NotFoundException('Order not found');
    return this.detailView(String(order.shop_id), updated, context);
  }

  private proofUrl(path: string) {
    const token = this.shareLinks.issue(
      path,
      new Date(Date.now() + ORDER_LIMITS.proofLinkHours * 60 * 60 * 1000),
    );
    return `${this.apiUrl}/public/payment-proofs/${encodeURIComponent(token)}`;
  }

  private encryptResult(value: unknown) {
    const key = Buffer.from(
      this.config.getOrThrow<string>('IDEMPOTENCY_ENCRYPTION_KEY'),
    );
    if (key.length !== 32)
      throw new Error('IDEMPOTENCY_ENCRYPTION_KEY must be 32 bytes');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([
      cipher.update(JSON.stringify(value)),
      cipher.final(),
    ]);
    return [iv, cipher.getAuthTag(), ciphertext]
      .map((part) => part.toString('base64url'))
      .join('.');
  }

  private decryptResult(value: string) {
    const [iv, tag, ciphertext] = value
      .split('.')
      .map((part) => Buffer.from(part, 'base64url'));
    const decipher = createDecipheriv(
      'aes-256-gcm',
      Buffer.from(this.config.getOrThrow<string>('IDEMPOTENCY_ENCRYPTION_KEY')),
      iv,
    );
    decipher.setAuthTag(tag);
    return JSON.parse(
      Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString(
        'utf8',
      ),
    ) as Record<string, unknown>;
  }

  private hashToken(token: string) {
    return createHash('sha256').update(token).digest('hex');
  }

  private imageExtension(buffer: Buffer, mime: string) {
    if (
      mime === 'image/png' &&
      buffer
        .subarray(0, 8)
        .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    )
      return 'png';
    if (
      mime === 'image/jpeg' &&
      buffer[0] === 0xff &&
      buffer[1] === 0xd8 &&
      buffer[2] === 0xff
    )
      return 'jpg';
    throw new BadRequestException(
      'Payment proof must be a valid PNG or JPEG image',
    );
  }

  private async shopIdForSlug(slug: string) {
    return this.repository.transaction(async (context) => {
      const shop = await this.repository.shopBySlug(slug, context.manager);
      if (!shop) throw new NotFoundException('Shop not found');
      return shop.id;
    });
  }

  private async assertOnlineOrders(shopId: string) {
    if (
      this.shopFeatures &&
      !(await this.shopFeatures.isEnabled(shopId, 'onlineOrders'))
    ) {
      throw new ForbiddenException(
        'Online ordering is not enabled for this shop',
      );
    }
  }

  private dayBoundary(value: string, end: boolean) {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
    if (!match) throw new BadRequestException('Date filter is invalid');
    const [, y, m, d] = match;
    const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
    if (date.toISOString().slice(0, 10) !== `${y}-${m}-${d}`)
      throw new BadRequestException('Date filter is invalid');
    if (end) date.setUTCDate(date.getUTCDate() + 1);
    date.setUTCHours(-5);
    return date;
  }

  private shopUnavailable() {
    return new ForbiddenException({
      code: 'SHOP_UNAVAILABLE',
      message: 'This storefront is currently unavailable',
    });
  }
}

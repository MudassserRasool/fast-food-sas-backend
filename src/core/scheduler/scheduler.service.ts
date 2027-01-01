import {
  Injectable,
  Logger,
  Optional,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { PosService } from '../../modules/pos/pos.service';
import { OrderService } from '../../modules/order/order.service';
import { ShopRepository } from '../../modules/shop/shop.repository';
import {
  verifyDomainHttps,
  verifyDomainRouting,
} from '../../modules/shop/domain-verifier';

@Injectable()
export class SchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SchedulerService.name);
  private reservationTimer?: NodeJS.Timeout;
  private expiring = false;
  private async releaseExpired() {
    if (this.expiring) return;
    this.expiring = true;
    try {
      for (let i = 0; i < 100; i++) {
        if (!(await this.orders.expireReservation())) break;
      }
    } catch {
      this.logger.warn('Reservation expiry failed');
    }
    try {
      if (this.pos) {
        const due = await this.database.$queryRaw<
          { shop_id: string }[]
        >`SELECT shop_id FROM sales
          WHERE status='held' AND reservation_active AND held_until<=now()
          GROUP BY shop_id ORDER BY min(held_until) LIMIT 100`;
        for (const shop of due) {
          await this.pos
            .releaseExpiredReservations(shop.shop_id)
            .catch(() =>
              this.logger.warn('Held bill expiry failed for a shop'),
            );
        }
      }
    } catch {
      this.logger.warn('Held bill expiry scan failed');
    } finally {
      this.expiring = false;
    }
  }
  private uploadTimer?: NodeJS.Timeout;
  private stockTimer?: NodeJS.Timeout;
  private domainTimer?: NodeJS.Timeout;
  private checkingDomains = false;
  private lastStockResetDay = '';

  constructor(
    private readonly config: ConfigService,
    private readonly database: PrismaClient,
    private readonly orders: OrderService,
    private readonly shops: ShopRepository,
    @Optional() private readonly pos?: PosService,
  ) {}

  onModuleInit() {
    this.reservationTimer = setInterval(
      () => void this.releaseExpired(),
      15000,
    );
    this.reservationTimer.unref();
    this.domainTimer = setInterval(() => {
      void this.checkDomains().catch(() =>
        this.logger.warn('Scheduled domain verification failed'),
      );
    }, 60 * 1000);
    this.domainTimer.unref();
    void this.checkDomains().catch(() =>
      this.logger.warn('Scheduled domain verification failed'),
    );
    this.uploadTimer = setInterval(
      () => {
        void this.orders
          .cleanupAbandonedUploads()
          .catch(() => this.logger.warn('Abandoned upload cleanup failed'));
      },
      60 * 60 * 1000,
    );
    this.uploadTimer.unref();
    if (this.config.get<string>('ENABLE_SCHEDULED_STOCK_RESET') === 'true') {
      this.stockTimer = setInterval(() => {
        void this.resetOutOfStockForNewKarachiDay().catch(() =>
          this.logger.warn('Scheduled stock reset failed'),
        );
      }, 60 * 1000);
      this.stockTimer.unref();
      void this.resetOutOfStockForNewKarachiDay().catch(() =>
        this.logger.warn('Scheduled stock reset failed'),
      );
    }
  }

  onModuleDestroy() {
    if (this.reservationTimer) clearInterval(this.reservationTimer);
    if (this.uploadTimer) clearInterval(this.uploadTimer);
    if (this.stockTimer) clearInterval(this.stockTimer);
    if (this.domainTimer) clearInterval(this.domainTimer);
  }

  private async checkDomains() {
    if (this.checkingDomains) return;
    this.checkingDomains = true;
    try {
      const domains = await this.shops.scheduledDomains();
      for (const domain of domains) {
        if (
          ['pending', 'certificate_pending'].includes(domain.state) &&
          domain.check_attempts >= 10
        ) {
          await this.shops.recheckDomain(
            domain.id,
            domain.state,
            'Verification retry limit reached',
          );
          continue;
        }
        let error: string | null = null;
        try {
          if (domain.state === 'certificate_pending')
            await verifyDomainHttps(domain.hostname);
          else
            await verifyDomainRouting(
              domain.hostname,
              domain.ownership_token,
              this.config.get<string>('STOREFRONT_PUBLIC_HOST') ?? '',
            );
        } catch (cause) {
          error =
            cause instanceof Error
              ? cause.message
              : 'Domain verification failed';
        }
        await this.shops.recheckDomain(domain.id, domain.state, error);
      }
    } finally {
      this.checkingDomains = false;
    }
  }

  private async resetOutOfStockForNewKarachiDay() {
    const day = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Karachi',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    if (day === this.lastStockResetDay) return;
    await this.database.products.updateMany({
      where: { isOutOfStock: true, deletedAt: null },
      data: { isOutOfStock: false },
    });
    this.lastStockResetDay = day;
  }
}

import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { OrderService } from '../../modules/order/order.service';

@Injectable()
export class SchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SchedulerService.name);
  private uploadTimer?: NodeJS.Timeout;
  private stockTimer?: NodeJS.Timeout;
  private lastStockResetDay = '';

  constructor(
    private readonly config: ConfigService,
    private readonly database: DataSource,
    private readonly orders: OrderService,
  ) {}

  onModuleInit() {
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
    if (this.uploadTimer) clearInterval(this.uploadTimer);
    if (this.stockTimer) clearInterval(this.stockTimer);
  }

  private async resetOutOfStockForNewKarachiDay() {
    const day = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Karachi',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    if (day === this.lastStockResetDay) return;
    await this.database.query(
      'UPDATE products SET is_out_of_stock=false,updated_at=now() WHERE is_out_of_stock=true AND deleted_at IS NULL',
    );
    this.lastStockResetDay = day;
  }
}

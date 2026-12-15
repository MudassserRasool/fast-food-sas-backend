import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { OtpService } from './otp.service';

@Injectable()
export class OtpCleanupScheduler implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;

  constructor(private readonly otp: OtpService) {}

  onModuleInit() {
    this.timer = setInterval(() => {
      void this.otp.cleanupExpired().catch(() => undefined);
    }, 60_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
}

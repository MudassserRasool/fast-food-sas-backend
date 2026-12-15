import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../core/database/database.module';
import { CustomerModule } from '../customer/customer.module';
import { BlockedNumberModule } from '../blocked-number/blocked-number.module';
import { TwilioVerify } from '../../integrations/twilio/twilio-verify';
import { OtpController } from './otp.controller';
import { OtpPanelController } from './otp-panel.controller';
import { OtpCleanupScheduler } from './otp-cleanup.scheduler';
import { OtpRepository } from './otp.repository';
import { OtpService, VERIFY_PROVIDER } from './otp.service';
import { RealtimeModule } from '../../core/realtime/realtime.module';

@Module({
  imports: [
    DatabaseModule,
    CustomerModule,
    BlockedNumberModule,
    RealtimeModule,
  ],
  controllers: [OtpController, OtpPanelController],
  providers: [
    OtpRepository,
    OtpService,
    OtpCleanupScheduler,
    TwilioVerify,
    { provide: VERIFY_PROVIDER, useExisting: TwilioVerify },
  ],
  exports: [OtpService],
})
export class OtpModule {}

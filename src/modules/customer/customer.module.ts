import { InventoryModule } from '../inventory/inventory.module';
import { CustomerJwtStrategy } from './strategies/customer-jwt.strategy';
import { PassportModule } from '@nestjs/passport';
import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../core/database/database.module';
import { AuthModule } from '../auth/auth.module';
import { CustomerRepository } from './customer.repository';
import { CustomerService } from './customer.service';
import { CustomerController } from './customer.controller';
import { CustomerPanelController } from './customer-panel.controller';
import { RealtimeModule } from '../../core/realtime/realtime.module';

@Module({
  imports: [
    InventoryModule,
    DatabaseModule,
    AuthModule,
    PassportModule,
    RealtimeModule,
  ],
  controllers: [CustomerController, CustomerPanelController],
  providers: [CustomerRepository, CustomerService, CustomerJwtStrategy],
  exports: [CustomerService],
})
export class CustomerModule {}

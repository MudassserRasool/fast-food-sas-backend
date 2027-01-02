import { PosVisibilityInterceptor } from './pos-visibility.interceptor';
import type { StaffSessionIdentity } from '../staff/staff.types';
import {
  OperationalGuard,
  StaffAction,
} from '../../common/guards/operational.guard';
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Patch,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { FeatureGuard } from '../../common/guards/feature.guard';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import type { PanelIdentity } from '../auth/auth.service';
import { ShopFeature } from '../shop-feature/shop-feature.constants';
import {
  CheckoutHeldDto,
  CancelRunningBillDto,
  CollectPosSaleDto,
  CreatePosSaleDto,
  ExchangePosSaleDto,
  ListPosDto,
  ReturnPosSaleDto,
  SettleRunningBillDto,
  UpdatePosSettingsDto,
} from './dto/pos.dto';
import { PosService } from './pos.service';
import { PickupStatusDto } from '../order/dto/pickup-status.dto';

type PanelRequest = {
  user: PanelIdentity &
    Partial<Pick<StaffSessionIdentity, 'actorType' | 'permissions'>>;
};
function canPostCredit(request: PanelRequest) {
  return (
    request.user.actorType !== 'staff' ||
    request.user.permissions?.includes('khata.manage') === true
  );
}

@ApiTags('POS')
@UseInterceptors(PosVisibilityInterceptor)
@ApiBearerAuth()
@UseGuards(OperationalGuard, TenantGuard, FeatureGuard)
@RequiresFeature(ShopFeature.pos)
@Controller()
export class PosController {
  constructor(private readonly pos: PosService) {}

  @StaffAction('pos.use')
  @Get('pos/settings')
  settings(@Req() request: PanelRequest) {
    return this.pos.settings(request.user.shopId!);
  }

  @Patch('pos/settings')
  updateSettings(
    @Req() request: PanelRequest,
    @Body() input: UpdatePosSettingsDto,
  ) {
    return this.pos.updateSettings(
      request.user.shopId!,
      request.user.userId,
      input,
    );
  }

  @StaffAction('pos.use')
  @Get('pos/items')
  items(
    @Req() request: PanelRequest,
    @Query('q') q?: string,
    @Query('limit') limit?: string,
  ) {
    const value = Number(limit ?? 100);
    return this.pos.listItems(
      request.user.shopId!,
      q,
      Number.isInteger(value) ? value : 100,
    );
  }

  @StaffAction('pos.use')
  @Get('pos/held-bills')
  held(@Req() request: PanelRequest, @Query() query: ListPosDto) {
    return this.pos.listHeldBills(
      request.user.shopId!,
      query.page,
      query.limit,
    );
  }

  @StaffAction('pos.use')
  @Post('pos/held-bills')
  hold(
    @Req() request: PanelRequest,
    @Headers('idempotency-key') key: string,
    @Body() input: CreatePosSaleDto,
  ) {
    return this.pos.createHeldBill(
      request.user.shopId!,
      request.user.userId,
      key ?? '',
      input,
    );
  }

  @StaffAction('pos.use')
  @Post('pos/held-bills/:saleId/resume')
  resume(
    @Req() request: PanelRequest,
    @Param('saleId', ParseUUIDPipe) saleId: string,
  ) {
    return this.pos.resumeHeldBill(
      request.user.shopId!,
      request.user.userId,
      saleId,
    );
  }

  @StaffAction('pos.use', 'payments.collect')
  @Post('pos/held-bills/:saleId/checkout')
  checkoutHeld(
    @Req() request: PanelRequest,
    @Param('saleId', ParseUUIDPipe) saleId: string,
    @Headers('idempotency-key') key: string,
    @Body() input: CheckoutHeldDto,
  ) {
    return this.pos.checkoutHeld(
      request.user.shopId!,
      request.user.userId,
      saleId,
      key ?? '',
      input,
      canPostCredit(request),
    );
  }

  @StaffAction('pos.use')
  @Delete('pos/held-bills/:saleId')
  cancel(
    @Req() request: PanelRequest,
    @Param('saleId', ParseUUIDPipe) saleId: string,
  ) {
    return this.pos.cancelHeldBill(
      request.user.shopId!,
      request.user.userId,
      saleId,
    );
  }

  @StaffAction('pos.use')
  @Get('pos/running-bills')
  runningBills(@Req() request: PanelRequest, @Query() query: ListPosDto) {
    return this.pos.listRunningBills(
      request.user.shopId!,
      query.page,
      query.limit,
    );
  }

  @StaffAction('pos.use')
  @Get('pos/running-bills/:saleId')
  runningBill(
    @Req() request: PanelRequest,
    @Param('saleId', ParseUUIDPipe) saleId: string,
  ) {
    return this.pos.getSale(request.user.shopId!, saleId);
  }

  @StaffAction('pos.use', 'payments.collect')
  @Post('pos/running-bills')
  createRunningBill(
    @Req() request: PanelRequest,
    @Headers('idempotency-key') key: string,
    @Body() input: CreatePosSaleDto,
  ) {
    return this.pos.createRunningBill(
      request.user.shopId!,
      request.user.userId,
      key ?? '',
      input,
    );
  }

  @StaffAction('pos.use', 'payments.collect')
  @Post('pos/running-bills/:saleId/settlements')
  settleRunningBill(
    @Req() request: PanelRequest,
    @Param('saleId', ParseUUIDPipe) saleId: string,
    @Headers('idempotency-key') key: string,
    @Body() input: SettleRunningBillDto,
  ) {
    return this.pos.settleRunningBill(
      request.user.shopId!,
      request.user.userId,
      saleId,
      key ?? '',
      input,
    );
  }

  @StaffAction('pos.use', 'payments.collect')
  @Post('pos/running-bills/:saleId/cancel')
  cancelRunningBill(
    @Req() request: PanelRequest,
    @Param('saleId', ParseUUIDPipe) saleId: string,
    @Headers('idempotency-key') key: string,
    @Body() input: CancelRunningBillDto,
  ) {
    return this.pos.cancelRunningBill(
      request.user.shopId!,
      request.user.userId,
      saleId,
      key ?? '',
      input,
    );
  }

  @StaffAction('pos.use')
  @Get('pos/sales')
  sales(@Req() request: PanelRequest, @Query() query: ListPosDto) {
    return this.pos.listSales(request.user.shopId!, query.page, query.limit);
  }

  @StaffAction('pos.use')
  @Get('pos/sales/:saleId')
  sale(
    @Req() request: PanelRequest,
    @Param('saleId', ParseUUIDPipe) saleId: string,
  ) {
    return this.pos.getSale(request.user.shopId!, saleId);
  }

  @StaffAction('pos.use')
  @Patch('pos/sales/:saleId/pickup-status')
  pickupStatus(
    @Req() request: PanelRequest,
    @Param('saleId', ParseUUIDPipe) saleId: string,
    @Body() input: PickupStatusDto,
  ) {
    return this.pos.transitionPickupStatus(
      request.user.shopId!,
      request.user.userId,
      saleId,
      input.pickupStatus,
    );
  }

  @StaffAction('pos.use', 'payments.collect')
  @Post('pos/sales')
  checkout(
    @Req() request: PanelRequest,
    @Headers('idempotency-key') key: string,
    @Body() input: CreatePosSaleDto,
  ) {
    return this.pos.checkoutImmediate(
      request.user.shopId!,
      request.user.userId,
      key ?? '',
      input,
      canPostCredit(request),
    );
  }

  @Post('pos/sales/:saleId/returns')
  returnSale(
    @Req() request: PanelRequest,
    @Param('saleId', ParseUUIDPipe) saleId: string,
    @Headers('idempotency-key') key: string,
    @Body() input: ReturnPosSaleDto,
  ) {
    return this.pos.returnSale(
      request.user.shopId!,
      request.user.userId,
      saleId,
      input,
      key ?? '',
    );
  }

  @Post('pos/sales/:saleId/exchanges')
  exchange(
    @Req() request: PanelRequest,
    @Param('saleId', ParseUUIDPipe) saleId: string,
    @Headers('idempotency-key') key: string,
    @Body() input: ExchangePosSaleDto,
  ) {
    return this.pos.exchange(
      request.user.shopId!,
      request.user.userId,
      saleId,
      key ?? '',
      input,
    );
  }

  @StaffAction('khata.manage', 'payments.collect')
  @Post('pos/customers/:customerId/collections')
  collect(
    @Req() request: PanelRequest,
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Body() input: CollectPosSaleDto,
  ) {
    return this.pos.collect(
      request.user.shopId!,
      request.user.userId,
      customerId,
      input.amountMinor,
      input.method,
    );
  }
}

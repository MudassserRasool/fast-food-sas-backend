import {
  OperationalGuard,
  StaffAction,
} from '../../common/guards/operational.guard';
import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import { FeatureGuard } from '../../common/guards/feature.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import type { PanelIdentity } from '../auth/auth.service';
import {
  AddTableItemsDto,
  AssignWaiterDto,
  CancelTableItemDto,
  ConfirmSharePaymentDto,
  CreateBillSplitsDto,
  DiningAreaDto,
  DiningTableDto,
  MergeTableDto,
  OpenTableDto,
  RequestTableItemCancellationDto,
  ReviewTableItemCancellationDto,
  RefundTableDepositDto,
  TableDepositDto,
  TableAdjustmentDto,
  SharePaymentDto,
  TicketStateDto,
  TransferTableDto,
  UpdateKitchenSettingsDto,
} from './dto/kitchen.dto';
import { KitchenService, type KitchenSourceType } from './kitchen.service';

@ApiTags('Kitchen')
@ApiBearerAuth()
@Controller('shop/kitchen')
@UseGuards(OperationalGuard, TenantGuard, FeatureGuard)
@RequiresFeature('kitchenDisplay')
export class KitchenController {
  constructor(private readonly kitchen: KitchenService) {}

  @StaffAction('kitchen.view')
  @Get('settings')
  settings(@Req() request: { user: PanelIdentity }) {
    return this.kitchen.settings(request.user.shopId!);
  }

  @Patch('settings')
  updateSettings(
    @Req() request: { user: PanelIdentity },
    @Body() input: UpdateKitchenSettingsDto,
  ) {
    return this.kitchen.updateSettings(
      request.user.shopId!,
      request.user.userId,
      input,
    );
  }

  @StaffAction('kitchen.view')
  @Get('tickets')
  listTickets(
    @Req() request: { user: PanelIdentity },
    @Query('state') state?: string,
    @Query('sourceType') sourceType?: KitchenSourceType,
  ) {
    return this.kitchen.listTickets(request.user.shopId!, state, sourceType);
  }

  @StaffAction('kitchen.view')
  @Get('tickets/:ticketId')
  ticket(
    @Req() request: { user: PanelIdentity },
    @Param('ticketId', ParseUUIDPipe) ticketId: string,
  ) {
    return this.kitchen.ticket(request.user.shopId!, ticketId);
  }

  @StaffAction('kitchen.view')
  @Get('tickets/:ticketId/print')
  @RequiresFeature('kitchenTickets')
  printTicket(
    @Req() request: { user: PanelIdentity },
    @Param('ticketId', ParseUUIDPipe) ticketId: string,
  ) {
    return this.kitchen.ticket(request.user.shopId!, ticketId);
  }

  @StaffAction('kitchen.update')
  @Patch('tickets/:ticketId/state')
  updateTicketState(
    @Req() request: { user: PanelIdentity },
    @Param('ticketId', ParseUUIDPipe) ticketId: string,
    @Body() input: TicketStateDto,
  ) {
    return this.kitchen.updateTicketState(
      request.user.shopId!,
      ticketId,
      request.user.userId,
      input,
    );
  }
}

@ApiTags('Tables and Waiter')
@ApiBearerAuth()
@Controller()
@UseGuards(OperationalGuard, TenantGuard, FeatureGuard)
@RequiresFeature('pos')
export class TableController {
  constructor(private readonly kitchen: KitchenService) {}

  @StaffAction('orders.create')
  @Get('shop/waiter/menu')
  waiterMenu(@Req() request: { user: PanelIdentity }) {
    return this.kitchen.waiterMenu(request.user.shopId!);
  }

  @StaffAction('tables.view')
  @Get('shop/tables/areas')
  areas(@Req() request: { user: PanelIdentity }) {
    return this.kitchen.areas(request.user.shopId!);
  }

  @Post('shop/tables/areas')
  createArea(
    @Req() request: { user: PanelIdentity },
    @Body() input: DiningAreaDto,
  ) {
    return this.kitchen.createArea(
      request.user.shopId!,
      request.user.userId,
      input,
    );
  }

  @Patch('shop/tables/areas/:areaId')
  updateArea(
    @Req() request: { user: PanelIdentity },
    @Param('areaId', ParseUUIDPipe) areaId: string,
    @Body() input: DiningAreaDto,
  ) {
    return this.kitchen.updateArea(
      request.user.shopId!,
      areaId,
      request.user.userId,
      input,
    );
  }

  @StaffAction('tables.view')
  @Get('shop/tables')
  tables(@Req() request: { user: PanelIdentity }) {
    return this.kitchen.tables(request.user.shopId!);
  }

  @Post('shop/tables')
  createTable(
    @Req() request: { user: PanelIdentity },
    @Body() input: DiningTableDto,
  ) {
    return this.kitchen.createTable(
      request.user.shopId!,
      request.user.userId,
      input,
    );
  }

  @Patch('shop/tables/:tableId')
  updateTable(
    @Req() request: { user: PanelIdentity },
    @Param('tableId', ParseUUIDPipe) tableId: string,
    @Body() input: DiningTableDto,
  ) {
    return this.kitchen.updateTable(
      request.user.shopId!,
      tableId,
      request.user.userId,
      input,
    );
  }

  @StaffAction('tables.manage')
  @Post('shop/tables/:tableId/sessions')
  openTable(
    @Req() request: { user: PanelIdentity },
    @Param('tableId', ParseUUIDPipe) tableId: string,
    @Body() input: OpenTableDto,
  ) {
    return this.kitchen.openTable(
      request.user.shopId!,
      tableId,
      request.user.userId,
      input,
    );
  }

  @StaffAction('tables.view')
  @Get('shop/table-sessions/:sessionId')
  session(
    @Req() request: { user: PanelIdentity },
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
  ) {
    return this.kitchen.session(
      request.user.shopId!,
      sessionId,
      request.user.userId,
    );
  }

  @StaffAction('tables.manage', 'orders.create')
  @Post('shop/table-sessions/:sessionId/items')
  addItems(
    @Req() request: { user: PanelIdentity },
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Body() input: AddTableItemsDto,
  ) {
    return this.kitchen.addSessionItems(
      request.user.shopId!,
      sessionId,
      request.user.userId,
      input,
    );
  }

  @StaffAction('tables.manage')
  @Post('shop/table-sessions/:sessionId/items/:itemId/cancel')
  cancelTableItem(
    @Req() request: { user: PanelIdentity },
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() input: CancelTableItemDto,
  ) {
    return this.kitchen.cancelTableItem(
      request.user.shopId!,
      sessionId,
      itemId,
      request.user.userId,
      input,
    );
  }

  @StaffAction('tables.manage')
  @Post('shop/table-sessions/:sessionId/items/:itemId/cancellation-requests')
  requestTableItemCancellation(
    @Req() request: { user: PanelIdentity },
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() input: RequestTableItemCancellationDto,
  ) {
    return this.kitchen.requestTableItemCancellation(
      request.user.shopId!,
      sessionId,
      itemId,
      request.user.userId,
      input,
    );
  }

  @StaffAction('tables.manage')
  @Post('shop/table-sessions/:sessionId/items/:itemId/serve')
  serveTableItem(
    @Req() request: { user: PanelIdentity },
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ) {
    return this.kitchen.serveTableItem(
      request.user.shopId!,
      sessionId,
      itemId,
      request.user.userId,
    );
  }

  @Get('shop/table-cancellation-requests')
  pendingTableItemCancellations(@Req() request: { user: PanelIdentity }) {
    return this.kitchen.pendingTableItemCancellations(request.user.shopId!);
  }

  @Post('shop/table-cancellation-requests/:requestId/review')
  reviewTableItemCancellation(
    @Req() request: { user: PanelIdentity },
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @Body() input: ReviewTableItemCancellationDto,
  ) {
    return this.kitchen.reviewTableItemCancellation(
      request.user.shopId!,
      requestId,
      request.user.userId,
      input,
    );
  }

  @StaffAction('tables.manage')
  @Patch('shop/table-sessions/:sessionId/waiter')
  assignWaiter(
    @Req() request: { user: PanelIdentity },
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Body() input: AssignWaiterDto,
  ) {
    return this.kitchen.assignWaiter(
      request.user.shopId!,
      sessionId,
      request.user.userId,
      input,
    );
  }

  @StaffAction('tables.manage')
  @Post('shop/table-sessions/:sessionId/assign-me')
  assignCurrentWaiter(
    @Req() request: { user: PanelIdentity },
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
  ) {
    return this.kitchen.assignWaiter(
      request.user.shopId!,
      sessionId,
      request.user.userId,
      {
        waiterUserId: request.user.userId,
      },
    );
  }

  @StaffAction('tables.manage')
  @Post('shop/table-sessions/:sessionId/transfer')
  transfer(
    @Req() request: { user: PanelIdentity },
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Body() input: TransferTableDto,
  ) {
    return this.kitchen.transferTable(
      request.user.shopId!,
      sessionId,
      request.user.userId,
      input,
    );
  }

  @StaffAction('tables.manage')
  @Post('shop/table-sessions/:sessionId/merge')
  merge(
    @Req() request: { user: PanelIdentity },
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Body() input: MergeTableDto,
  ) {
    return this.kitchen.mergeTables(
      request.user.shopId!,
      sessionId,
      request.user.userId,
      input,
    );
  }

  @StaffAction('tables.view')
  @Get('shop/table-sessions/:sessionId/provisional-bill')
  provisionalBill(
    @Req() request: { user: PanelIdentity },
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
  ) {
    return this.kitchen.provisionalBill(
      request.user.shopId!,
      sessionId,
      undefined,
      request.user.userId,
    );
  }

  @StaffAction('tables.manage')
  @Post('shop/table-sessions/:sessionId/splits')
  splits(
    @Req() request: { user: PanelIdentity },
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Body() input: CreateBillSplitsDto,
  ) {
    return this.kitchen.createSplits(
      request.user.shopId!,
      sessionId,
      request.user.userId,
      input,
    );
  }

  @StaffAction('tables.manage', 'discount.apply')
  @Patch('shop/table-sessions/:sessionId/adjustment')
  adjustTableBill(
    @Req() request: { user: PanelIdentity },
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Body() input: TableAdjustmentDto,
  ) {
    return this.kitchen.setTableAdjustment(
      request.user.shopId!,
      sessionId,
      request.user.userId,
      input,
    );
  }

  @StaffAction('tables.manage', 'payments.collect')
  @Post('shop/table-sessions/:sessionId/shares/:shareId/payments')
  payShare(
    @Req() request: { user: PanelIdentity },
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Param('shareId', ParseUUIDPipe) shareId: string,
    @Body() input: SharePaymentDto,
  ) {
    return this.kitchen.recordSharePayment(
      request.user.shopId!,
      sessionId,
      shareId,
      request.user.userId,
      input,
    );
  }

  @StaffAction('tables.manage', 'payments.collect')
  @Post('shop/table-sessions/:sessionId/deposits')
  tableDeposit(
    @Req() request: { user: PanelIdentity },
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Body() input: TableDepositDto,
  ) {
    return this.kitchen.recordTableDeposit(
      request.user.shopId!,
      sessionId,
      request.user.userId,
      input,
    );
  }

  @StaffAction('payments.confirm')
  @Post('shop/table-sessions/:sessionId/deposits/:depositId/confirm')
  confirmTableDeposit(
    @Req() request: { user: PanelIdentity },
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Param('depositId', ParseUUIDPipe) depositId: string,
    @Body() input: { status: 'confirmed' | 'rejected' },
  ) {
    return this.kitchen.confirmTableDeposit(
      request.user.shopId!,
      sessionId,
      depositId,
      request.user.userId,
      input.status,
    );
  }

  @Post('shop/table-sessions/:sessionId/deposits/:depositId/refunds')
  refundTableDeposit(
    @Req() request: { user: PanelIdentity },
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Param('depositId', ParseUUIDPipe) depositId: string,
    @Body() input: RefundTableDepositDto,
  ) {
    return this.kitchen.refundTableDeposit(
      request.user.shopId!,
      sessionId,
      depositId,
      request.user.userId,
      input,
    );
  }

  @StaffAction('payments.confirm')
  @Post(
    'shop/table-sessions/:sessionId/shares/:shareId/payments/:paymentId/confirm',
  )
  confirmSharePayment(
    @Req() request: { user: PanelIdentity },
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Param('shareId', ParseUUIDPipe) shareId: string,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
    @Body() input: ConfirmSharePaymentDto,
  ) {
    return this.kitchen.confirmSharePayment(
      request.user.shopId!,
      paymentId,
      request.user.userId,
      input,
      sessionId,
      shareId,
    );
  }

  @StaffAction('tables.manage')
  @Post('shop/table-sessions/:sessionId/request-bill')
  requestBill(
    @Req() request: { user: PanelIdentity },
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
  ) {
    return this.kitchen.requestBill(
      request.user.shopId!,
      sessionId,
      request.user.userId,
    );
  }

  @StaffAction('tables.manage')
  @Post('shop/table-sessions/:sessionId/close')
  close(
    @Req() request: { user: PanelIdentity },
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
  ) {
    return this.kitchen.closeTable(
      request.user.shopId!,
      sessionId,
      request.user.userId,
    );
  }

  @StaffAction('tables.view')
  @Get('shop/waiter/my-tables')
  myTables(@Req() request: { user: PanelIdentity }) {
    return this.kitchen.myTables(request.user.shopId!, request.user.userId);
  }

  @StaffAction('tables.view')
  @Get('shop/waiter/history')
  myHistory(@Req() request: { user: PanelIdentity }) {
    return this.kitchen.myHistory(request.user.shopId!, request.user.userId);
  }
}

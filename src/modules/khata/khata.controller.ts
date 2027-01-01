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
  Post,
  Patch,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { FeatureGuard } from '../../common/guards/feature.guard';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import type { PanelIdentity } from '../auth/auth.service';
import {
  CollectionDto,
  CreateKhataCustomerDto,
  CreditPinApprovalDto,
  CreditApprovalRequestDto,
  LinkOnlineCustomerDto,
  MergeDecisionDto,
  MergeRequestDto,
  OpeningBalanceDto,
  OwnerPinDto,
  ReturnDto,
  UpdateKhataCustomerDto,
} from './dto/khata.dto';
import { KhataService } from './khata.service';

interface ShopRequest {
  user: PanelIdentity & { actorType?: 'user' | 'staff' };
}

@ApiTags('Customer Khata')
@ApiBearerAuth()
@UseGuards(OperationalGuard, TenantGuard, FeatureGuard)
@RequiresFeature('customerKhata')
@Controller('shop/khata')
export class KhataController {
  constructor(private readonly khata: KhataService) {}

  @StaffAction('khata.read')
  @Get('customers')
  @ApiOperation({ summary: 'List shop Khata profiles and current balances' })
  listCustomers(
    @Req() request: ShopRequest,
    @Query('page') page = '1',
    @Query('limit') limit = '20',
    @Query('search') search?: string,
  ) {
    return this.khata.listCustomers(
      request.user.shopId!,
      Number(page),
      Number(limit),
      search,
    );
  }

  @StaffAction('khata.manage')
  @Post('customers')
  createCustomer(
    @Req() request: ShopRequest,
    @Body() input: CreateKhataCustomerDto,
  ) {
    return this.khata.createCustomer(
      request.user.shopId!,
      input,
      request.user.userId,
      request.user.actorType ?? 'user',
    );
  }

  @StaffAction('khata.read')
  @Get('customers/:id')
  getCustomer(
    @Req() request: ShopRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.khata.getCustomer(request.user.shopId!, id);
  }

  @Patch('customers/:id')
  @StaffAction('khata.manage')
  updateCustomer(
    @Req() request: ShopRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: UpdateKhataCustomerDto,
  ) {
    return this.khata.updateCustomer(
      request.user.shopId!,
      id,
      input,
      request.user.userId,
      request.user.actorType ?? 'user',
    );
  }

  @Post('customers/:id/link-online')
  @StaffAction('khata.manage')
  linkOnlineCustomer(
    @Req() request: ShopRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: LinkOnlineCustomerDto,
  ) {
    return this.khata.linkOnlineCustomer(
      request.user.shopId!,
      id,
      input.customerId,
      request.user.userId,
      request.user.actorType ?? 'user',
    );
  }

  @Post('customers/:id/opening-balance')
  @StaffAction('khata.manage')
  openingBalance(
    @Req() request: ShopRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: OpeningBalanceDto,
  ) {
    return this.khata.openingBalance(
      request.user.shopId!,
      id,
      input,
      request.user.userId,
      request.user.actorType ?? 'user',
    );
  }

  @StaffAction('khata.read')
  @Get('customers/:id/statement')
  statement(
    @Req() request: ShopRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.khata.statement(request.user.shopId!, id, from, to);
  }

  @Post('customers/:id/merge-requests')
  @StaffAction('khata.manage')
  requestMerge(
    @Req() request: ShopRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: MergeRequestDto,
  ) {
    return this.khata.requestMerge(
      request.user.shopId!,
      id,
      input.targetCustomerId,
      input.verificationNote,
      request.user.userId,
      request.user.actorType ?? 'user',
    );
  }

  @Get('merge-requests')
  @StaffAction('khata.read')
  listMergeRequests(@Req() request: ShopRequest) {
    return this.khata.listMergeRequests(request.user.shopId!);
  }

  @Post('merge-requests/:id/approve')
  approveMerge(
    @Req() request: ShopRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: MergeDecisionDto,
  ) {
    return this.khata.decideMerge(
      request.user.shopId!,
      id,
      true,
      request.user.userId,
      input.reason,
    );
  }

  @StaffAction('khata.manage')
  @Post('credit-approvals/:id/approve-pin')
  approveCreditWithPin(
    @Req() request: ShopRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: CreditPinApprovalDto,
  ) {
    return this.khata.approveCreditWithOwnerPin(
      request.user.shopId!,
      id,
      input.pin,
      request.user.userId,
      input.reason,
    );
  }

  @StaffAction('khata.read')
  @Get('credit-approvals/:id')
  getCreditApproval(
    @Req() request: ShopRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.khata.getCreditApproval(request.user.shopId!, id);
  }

  @Get('owner-pin')
  ownerPinStatus(@Req() request: ShopRequest) {
    return this.khata.ownerPinStatus(request.user.shopId!);
  }

  @Post('owner-pin')
  setOwnerPin(@Req() request: ShopRequest, @Body() input: OwnerPinDto) {
    return this.khata.setOwnerPin(
      request.user.shopId!,
      input.pin,
      input.currentPin,
      request.user.userId,
    );
  }

  @Post('merge-requests/:id/reject')
  rejectMerge(
    @Req() request: ShopRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: MergeDecisionDto,
  ) {
    return this.khata.decideMerge(
      request.user.shopId!,
      id,
      false,
      request.user.userId,
      input.reason,
    );
  }

  @StaffAction('khata.manage')
  @Post('credit-approvals')
  requestCreditApproval(
    @Req() request: ShopRequest,
    @Body() input: CreditApprovalRequestDto,
  ) {
    return this.khata.requestCreditApproval(
      request.user.shopId!,
      input.customerId,
      input,
      input.reason,
      request.user.userId,
      request.user.actorType ?? 'user',
    );
  }

  @Post('credit-approvals/:id/approve')
  approveCredit(
    @Req() request: ShopRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: MergeDecisionDto,
  ) {
    return this.khata.decideCreditApproval(
      request.user.shopId!,
      id,
      true,
      request.user.userId,
      input.reason,
      'remote',
      request.user.userId,
      request.user.actorType ?? 'user',
    );
  }

  @Post('credit-approvals/:id/reject')
  rejectCredit(
    @Req() request: ShopRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: MergeDecisionDto,
  ) {
    return this.khata.decideCreditApproval(
      request.user.shopId!,
      id,
      false,
      request.user.userId,
      input.reason,
    );
  }

  @StaffAction('khata.manage', 'payments.collect')
  @Post('collections')
  collect(@Req() request: ShopRequest, @Body() input: CollectionDto) {
    return this.khata.collect(
      request.user.shopId!,
      input.customerId,
      input.amountMinor,
      input.invoiceIds,
      input.confirmExcessAllocation,
      input.note,
      request.user.userId,
      input.method ?? 'cash',
      request.user.actorType ?? 'user',
    );
  }

  @StaffAction('khata.read')
  @Get('invoices/:id')
  getInvoice(
    @Req() request: ShopRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.khata.getInvoice(request.user.shopId!, id);
  }

  @Post('invoices/:id/returns')
  @StaffAction('khata.manage')
  returnInvoice(
    @Req() request: ShopRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: ReturnDto,
  ) {
    return this.khata.returnInvoice(
      request.user.shopId!,
      id,
      input.items,
      input.reason,
      request.user.userId,
      request.user.actorType ?? 'user',
    );
  }

  @Get('reports/outstanding')
  @StaffAction('khata.read')
  outstanding(@Req() request: ShopRequest) {
    return this.khata.outstandingReport(request.user.shopId!);
  }
}

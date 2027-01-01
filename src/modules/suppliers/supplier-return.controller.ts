import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/constants/access';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import { FeatureGuard } from '../../common/guards/feature.guard';
import type { PanelIdentity } from '../auth/auth.service';
import { SupplierService } from './supplier.service';
import {
  CreateSupplierReturnDto,
  CreateSupplierReturnSettlementDto,
  HandoverSupplierReturnDto,
  ReceiveSupplierReplacementDto,
} from './dto/supplier.dto';
import { SupplierInventoryFeatureGuard } from './supplier-inventory-feature.guard';

@ApiTags('Supplier returns')
@ApiBearerAuth()
@UseGuards(
  JwtAuthGuard,
  RolesGuard,
  TenantGuard,
  FeatureGuard,
  SupplierInventoryFeatureGuard,
)
@Roles(Role.Shopkeeper)
@RequiresFeature('supplierKhata')
@Controller('supplier-returns')
export class SupplierReturnController {
  constructor(private readonly suppliers: SupplierService) {}

  @Post()
  @ApiOperation({ summary: 'Quarantine stock for a supplier claim' })
  create(
    @Req() request: { user: PanelIdentity },
    @Body() input: CreateSupplierReturnDto,
  ) {
    return this.suppliers.createReturn(
      request.user.shopId!,
      request.user.userId,
      input,
    );
  }

  @Get(':returnId')
  @ApiOperation({ summary: 'Read supplier return quantities and settlements' })
  get(
    @Req() request: { user: PanelIdentity },
    @Param('returnId', ParseUUIDPipe) returnId: string,
  ) {
    return this.suppliers.getReturn(request.user.shopId!, returnId);
  }

  @Post(':returnId/handover')
  @ApiOperation({ summary: 'Record physical handover to the supplier' })
  handover(
    @Req() request: { user: PanelIdentity },
    @Param('returnId', ParseUUIDPipe) returnId: string,
    @Body() input: HandoverSupplierReturnDto,
  ) {
    return this.suppliers.handoverReturn(
      request.user.shopId!,
      request.user.userId,
      returnId,
      input,
    );
  }

  @Post(':returnId/settlements')
  @ApiOperation({
    summary: 'Record a supplier refund, credit, replacement or rejection',
  })
  settle(
    @Req() request: { user: PanelIdentity },
    @Param('returnId', ParseUUIDPipe) returnId: string,
    @Body() input: CreateSupplierReturnSettlementDto,
  ) {
    return this.suppliers.settleReturn(
      request.user.shopId!,
      request.user.userId,
      returnId,
      input,
    );
  }

  @Post(':returnId/replacements')
  @ApiOperation({
    summary: 'Receive replacement stock from an approved supplier claim',
  })
  receiveReplacement(
    @Req() request: { user: PanelIdentity },
    @Param('returnId', ParseUUIDPipe) returnId: string,
    @Body() input: ReceiveSupplierReplacementDto,
  ) {
    return this.suppliers.receiveReplacement(
      request.user.shopId!,
      request.user.userId,
      returnId,
      input,
    );
  }
}

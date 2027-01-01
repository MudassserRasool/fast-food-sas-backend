import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  ParseUUIDPipe,
  Post,
  Query,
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
  CreateSupplierDto,
  CreateSupplierPurchaseDto,
  ListSuppliersDto,
  RecordSupplierPaymentDto,
  UpdateSupplierDto,
} from './dto/supplier.dto';
import { SupplierInventoryFeatureGuard } from './supplier-inventory-feature.guard';

@ApiTags('Suppliers')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, TenantGuard, FeatureGuard)
@Roles(Role.Shopkeeper)
@RequiresFeature('supplierKhata')
@Controller('suppliers')
export class SupplierController {
  constructor(private readonly suppliers: SupplierService) {}

  @Get()
  @ApiOperation({ summary: 'List suppliers and current signed balances' })
  list(
    @Req() request: { user: PanelIdentity },
    @Query() query: ListSuppliersDto,
  ) {
    return this.suppliers.list(request.user.shopId!, query);
  }

  @Post()
  @ApiOperation({ summary: 'Create a supplier profile and opening balance' })
  create(
    @Req() request: { user: PanelIdentity },
    @Body() input: CreateSupplierDto,
  ) {
    return this.suppliers.create(
      request.user.shopId!,
      request.user.userId,
      input,
    );
  }

  @Patch(':supplierId')
  @ApiOperation({ summary: 'Update a supplier profile' })
  update(
    @Req() request: { user: PanelIdentity },
    @Param('supplierId', ParseUUIDPipe) supplierId: string,
    @Body() input: UpdateSupplierDto,
  ) {
    return this.suppliers.update(request.user.shopId!, supplierId, input);
  }

  @Get(':supplierId')
  @ApiOperation({ summary: 'Read a supplier balance, purchases and history' })
  get(
    @Req() request: { user: PanelIdentity },
    @Param('supplierId', ParseUUIDPipe) supplierId: string,
  ) {
    return this.suppliers.get(request.user.shopId!, supplierId);
  }

  @Post(':supplierId/purchases')
  @UseGuards(SupplierInventoryFeatureGuard)
  @ApiOperation({ summary: 'Record a supplier purchase and receive stock' })
  purchase(
    @Req() request: { user: PanelIdentity },
    @Param('supplierId', ParseUUIDPipe) supplierId: string,
    @Body() input: CreateSupplierPurchaseDto,
  ) {
    return this.suppliers.createPurchase(
      request.user.shopId!,
      request.user.userId,
      supplierId,
      input,
    );
  }

  @Post(':supplierId/payments')
  @ApiOperation({
    summary: 'Record a payment and allocate it to open purchases',
  })
  payment(
    @Req() request: { user: PanelIdentity },
    @Param('supplierId', ParseUUIDPipe) supplierId: string,
    @Body() input: RecordSupplierPaymentDto,
  ) {
    return this.suppliers.recordPayment(
      request.user.shopId!,
      request.user.userId,
      supplierId,
      input,
    );
  }
}

@ApiTags('Supplier purchases')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, TenantGuard, FeatureGuard)
@Roles(Role.Shopkeeper)
@RequiresFeature('inventory')
@Controller('supplier-purchases')
export class SupplierPurchaseController {
  constructor(private readonly suppliers: SupplierService) {}

  @Post()
  @ApiOperation({
    summary: 'Record an unnamed cash purchase and receive stock',
  })
  createUnnamed(
    @Req() request: { user: PanelIdentity },
    @Body() input: CreateSupplierPurchaseDto,
  ) {
    return this.suppliers.createPurchase(
      request.user.shopId!,
      request.user.userId,
      null,
      input,
    );
  }
}

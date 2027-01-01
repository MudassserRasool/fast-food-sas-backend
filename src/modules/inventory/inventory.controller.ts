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
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import { PaginationDto } from '../../common/dto/pagination.dto';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { FeatureGuard } from '../../common/guards/feature.guard';
import type { PanelIdentity } from '../auth/auth.service';
import { ItemDto, MovementDto } from './inventory.dto';
import { InventoryService } from './inventory.service';

type OwnerRequest = { user: PanelIdentity & { shopId: string } };

@ApiTags('Inventory')
@ApiBearerAuth()
@Controller('inventory')
@UseGuards(OperationalGuard, TenantGuard, FeatureGuard)
@RequiresFeature('inventory')
export class InventoryController {
  constructor(private readonly service: InventoryService) {}
  @StaffAction('inventory.view')
  @Get('items')
  @ApiOperation({ summary: 'List stock, package sizes and recipe ingredients' })
  items(@Req() req: OwnerRequest, @Query() page: PaginationDto) {
    return this.service.items(req.user.shopId, page);
  }
  @Put('items/:productId')
  @ApiOperation({ summary: 'Configure inventory for an existing shop product' })
  save(
    @Req() req: OwnerRequest,
    @Param('productId', ParseUUIDPipe) id: string,
    @Body() input: ItemDto,
  ) {
    return this.service.save(req.user.shopId, id, input);
  }
  @StaffAction('inventory.view')
  @Get('movements')
  @ApiOperation({ summary: 'Review the immutable shop stock history' })
  movements(@Req() req: OwnerRequest, @Query() page: PaginationDto) {
    return this.service.movements(req.user.shopId, page);
  }
  @StaffAction('inventory.adjust')
  @Post('movements')
  @ApiOperation({ summary: 'Receive, correct or write off stock' })
  post(@Req() req: OwnerRequest, @Body() input: MovementDto) {
    return this.service.post(req.user.shopId, req.user.userId, input);
  }
}

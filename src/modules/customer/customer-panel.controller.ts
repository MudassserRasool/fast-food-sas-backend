import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/constants/access';
import { ListCustomersDto } from './dto/list-customers.dto';
import type { PanelIdentity } from '../auth/auth.service';
import { CustomerService } from './customer.service';

@ApiTags('Shop customers')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
@Roles(Role.Shopkeeper)
@Controller('shop/customers')
export class CustomerPanelController {
  constructor(private readonly customers: CustomerService) {}

  @Get()
  list(
    @Req() request: { user: PanelIdentity },
    @Query() query: ListCustomersDto,
  ) {
    return this.customers.list(
      request.user.shopId!,
      query.page,
      query.limit,
      query.search,
    );
  }
}

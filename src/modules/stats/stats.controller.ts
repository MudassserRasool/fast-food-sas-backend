import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Role } from '../../common/constants/access';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import type { PanelIdentity } from '../auth/auth.service';
import { DashboardRangeDto } from './dto/dashboard-range.dto';
import { StatsService } from './stats.service';

@ApiTags('Dashboard statistics')
@Controller()
export class StatsController {
  constructor(private readonly stats: StatsService) {}

  @Get('admin/stats/dashboard')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SuperAdmin)
  @ApiBearerAuth()
  admin(@Query() range: DashboardRangeDto) {
    return this.stats.adminDashboard(range);
  }

  @Get('shop/stats/dashboard')
  @UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
  @Roles(Role.Shopkeeper)
  @ApiBearerAuth()
  shop(
    @Req() request: { user: PanelIdentity },
    @Query() range: DashboardRangeDto,
  ) {
    return this.stats.shopDashboard(request.user.shopId!, range);
  }
}

import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Role } from '../../common/constants/access';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { FeatureGuard } from '../../common/guards/feature.guard';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { ShopFeature } from '../shop-feature/shop-feature.constants';
import type { PanelIdentity } from '../auth/auth.service';
import { DailyReportRangeDto } from './reporting.dto';
import { ReportingService } from './reporting.service';

@ApiTags('Shop reports')
@Controller()
export class ReportingController {
  constructor(private readonly reporting: ReportingService) {}

  @Get('shop/reports/daily')
  @UseGuards(JwtAuthGuard, RolesGuard, TenantGuard, FeatureGuard)
  @Roles(Role.Shopkeeper)
  @RequiresFeature(ShopFeature.reports)
  @ApiBearerAuth()
  daily(
    @Req() request: { user: PanelIdentity },
    @Query() query: DailyReportRangeDto,
  ) {
    return this.reporting.dailyReport(request.user.shopId!, query);
  }
}

import { Controller, Get, Param, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/constants/access';
import { OtpService } from './otp.service';
import type { PanelIdentity } from '../auth/auth.service';
import { PaginationDto } from '../../common/dto/pagination.dto';

@ApiTags('Customer OTP administration')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
@Roles(Role.Shopkeeper)
@Controller('shop/otp-requests')
export class OtpPanelController {
  constructor(private readonly otp: OtpService) {}

  @Get()
  list(@Req() request: { user: PanelIdentity }, @Query() query: PaginationDto) {
    return this.otp.listPending(request.user.shopId!, query.page, query.limit);
  }

  @Get(':id/reveal')
  reveal(@Req() request: { user: PanelIdentity }, @Param('id') id: string) {
    return this.otp.reveal(request.user.shopId!, id);
  }
}

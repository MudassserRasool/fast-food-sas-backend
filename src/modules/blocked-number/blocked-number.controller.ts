import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BlockedNumberService } from './blocked-number.service';
import { CreateBlockedNumberDto } from './dto/create-blocked-number.dto';
import { PaginationDto } from '../../common/dto/pagination.dto';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/constants/access';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import type { PanelIdentity } from '../auth/auth.service';

@ApiTags('Blocked numbers')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
@Roles(Role.Shopkeeper)
@Controller('blocked-numbers')
export class BlockedNumberController {
  constructor(private readonly blocked: BlockedNumberService) {}

  @Get()
  @ApiOperation({ summary: 'List own blocked numbers (shopkeeper)' })
  list(@Req() request: { user: PanelIdentity }, @Query() query: PaginationDto) {
    return this.blocked.list(request.user.shopId!, query.page, query.limit);
  }

  @Post()
  @ApiOperation({ summary: 'Block a phone with a reason (shopkeeper)' })
  block(
    @Req() request: { user: PanelIdentity },
    @Body() input: CreateBlockedNumberDto,
  ) {
    return this.blocked.block(
      request.user.shopId!,
      input.phone,
      input.reason,
      request.user.userId,
    );
  }

  @Delete(':phone')
  @ApiOperation({ summary: 'Unblock a phone (shopkeeper)' })
  unblock(
    @Req() request: { user: PanelIdentity },
    @Param('phone') phone: string,
  ) {
    return this.blocked.unblock(request.user.shopId!, phone);
  }
}

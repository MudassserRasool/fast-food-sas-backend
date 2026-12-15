import {
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Role } from '../../common/constants/access';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import type { PanelIdentity } from '../auth/auth.service';
import { ReceiptService } from './receipt.service';

@ApiTags('Receipts')
@Controller()
export class ReceiptController {
  constructor(private readonly receipts: ReceiptService) {}

  @Post('orders/:id/receipt')
  @UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
  @Roles(Role.Shopkeeper)
  @ApiBearerAuth()
  generate(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.receipts.generate(request.user.shopId!, id);
  }

  @Get('orders/:id/receipt')
  @UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
  @Roles(Role.Shopkeeper)
  @ApiBearerAuth()
  metadata(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.receipts.metadata(request.user.shopId!, id);
  }

  @Post('orders/:id/receipt/regenerate')
  @UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
  @Roles(Role.Shopkeeper)
  @ApiBearerAuth()
  regenerate(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.receipts.regenerate(request.user.shopId!, id);
  }

  @Post('orders/:id/receipt/reissue')
  @UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
  @Roles(Role.Shopkeeper)
  @ApiBearerAuth()
  reissue(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.receipts.reissue(request.user.shopId!, id);
  }

  @Delete('orders/:id/receipt')
  @UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
  @Roles(Role.Shopkeeper)
  @ApiBearerAuth()
  revoke(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.receipts.revoke(request.user.shopId!, id);
  }

  @Get('public/receipts/:token')
  async publicPdf(@Param('token') token: string, @Res() response: Response) {
    const receipt = await this.receipts.publicPdf(token);
    response
      .type('application/pdf')
      .setHeader(
        'Content-Disposition',
        `inline; filename="${receipt.orderNumber}.pdf"`,
      )
      .setHeader('Cache-Control', 'private, no-store')
      .send(receipt.bytes);
  }
}

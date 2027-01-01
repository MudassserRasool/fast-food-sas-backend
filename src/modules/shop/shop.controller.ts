import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { OwnShopDto } from './dto/own-shop.dto';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { ListShopsDto } from './dto/list-shops.dto';
import { CreateShopDto } from './dto/create-shop.dto';
import { UpdateShopDto } from './dto/update-shop.dto';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Patch,
  Query,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { ShopService } from './shop.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/constants/access';
import type { PanelIdentity } from '../auth/auth.service';

class ShopTransitionDto {
  @ApiProperty({ enum: ['approve', 'suspend', 'reactivate'] })
  @IsIn(['approve', 'suspend', 'reactivate'])
  action!: 'approve' | 'suspend' | 'reactivate';

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

@ApiTags('Shops')
@Controller('shops')
export class ShopController {
  constructor(private readonly shops: ShopService) {}

  @Get('me')
  @UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
  @Roles(Role.Shopkeeper)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Read own shop profile (shopkeeper)' })
  own(@Req() request: { user: PanelIdentity }) {
    return this.shops.get(request.user.shopId!);
  }

  @Patch('me')
  @UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
  @Roles(Role.Shopkeeper)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update own shop profile (shopkeeper)' })
  updateOwn(
    @Req() request: { user: PanelIdentity },
    @Body() input: OwnShopDto,
  ) {
    return this.shops.update(request.user.shopId!, input);
  }

  @Post()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SuperAdmin)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Onboard a shop (super admin)' })
  create(
    @Body() input: CreateShopDto,
    @Req() request: { user: PanelIdentity },
  ) {
    return this.shops.create(input, request.user.userId);
  }

  @Get()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SuperAdmin)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'List shops with order and customer counts (super admin)',
  })
  list(@Query() query: ListShopsDto) {
    return this.shops.list(query.page, query.limit, query.status);
  }

  @Get(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SuperAdmin)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Read shop details (super admin)' })
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.shops.get(id);
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SuperAdmin)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Edit shop and domain settings (super admin)' })
  update(@Param('id', ParseUUIDPipe) id: string, @Body() input: UpdateShopDto) {
    return this.shops.update(id, input);
  }

  @Get(':id/domains')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SuperAdmin)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List domain verification records (super admin)' })
  domains(@Param('id', ParseUUIDPipe) id: string) {
    return this.shops.domainRequests(id);
  }

  @Post(':id/domains/:domainId/retry')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SuperAdmin)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Retry a pending domain verification (super admin)',
  })
  retryDomain(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('domainId', ParseUUIDPipe) domainId: string,
  ) {
    return this.shops.retryDomain(id, domainId);
  }

  @Delete(':id/domains/:domainId')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SuperAdmin)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Cancel or remove a shop domain (super admin)' })
  cancelDomain(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('domainId', ParseUUIDPipe) domainId: string,
  ) {
    return this.shops.cancelDomain(id, domainId);
  }

  @Get('public/domain')
  @ApiOperation({ summary: 'Resolve a connected storefront hostname (public)' })
  publicDomain(@Query('hostname') hostname: string) {
    return this.shops.publicByDomain(hostname);
  }

  @Get('public/domain/certificate-approval')
  @ApiOperation({ summary: 'Approve a pending on-demand certificate request' })
  certificateApproval(@Query('hostname') hostname: string) {
    return this.shops.certificateApproved(hostname);
  }

  @Get('public/:slug')
  @ApiOperation({ summary: 'Resolve a storefront slug (public)' })
  publicSlug(@Param('slug') slug: string) {
    return this.shops.publicBySlug(slug);
  }

  @Post(':id/reload')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SuperAdmin)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Request a shop panel reload (super admin)' })
  reload(@Param('id', ParseUUIDPipe) id: string) {
    return this.shops.requestReload(id);
  }

  @Get(':id/logo')
  @ApiOperation({ summary: 'Read a shop logo' })
  async logo(
    @Param('id', ParseUUIDPipe) id: string,
    @Res() response: Response,
  ) {
    const logo = await this.shops.readLogo(id);
    response.setHeader('Cache-Control', 'no-cache');
    response.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    response.type(logo.mime).send(logo.bytes);
  }

  @Post(':id/logo')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SuperAdmin)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 5 * 1024 * 1024, files: 1 },
    }),
  )
  @ApiBearerAuth()
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Set the shop logo (super admin)' })
  uploadLogo(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file?: { buffer: Buffer; mimetype: string },
  ) {
    if (!file) throw new BadRequestException('Choose a PNG or JPEG logo');
    return this.shops.uploadLogo(id, file.buffer, file.mimetype);
  }

  @Post(':id/status')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SuperAdmin)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Approve, suspend or reactivate a shop (super admin)',
  })
  transition(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: ShopTransitionDto,
    @Req() request: { user: PanelIdentity },
  ) {
    return this.shops.transition(
      id,
      input.action,
      input.reason,
      request.user.userId,
    );
  }
}

import { OperatingPolicyDto } from './dto/operating-policy.dto';
import { isUUID } from 'class-validator';
import { ForbiddenException } from '@nestjs/common';
import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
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
import type { PanelIdentity } from '../auth/auth.service';
import {
  ShopFeatureOverridesDto,
  AssignShopModelDto,
} from './dto/shop-feature-overrides.dto';
import { ShopModelDto } from './dto/shop-model.dto';
import { ShopFeatureService } from './shop-feature.service';

@ApiTags('Shop models')
@Controller('shop-models')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.SuperAdmin)
@ApiBearerAuth()
export class ShopModelController {
  constructor(private readonly features: ShopFeatureService) {}

  @Get()
  @ApiOperation({ summary: 'List business models and their feature defaults' })
  list() {
    return this.features.listModels();
  }

  @Post()
  @ApiOperation({ summary: 'Create a business model' })
  create(@Body() input: ShopModelDto, @Req() request: { user: PanelIdentity }) {
    return this.features.createModel(input, request.user.userId);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Edit business model defaults' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: ShopModelDto,
    @Req() request: { user: PanelIdentity },
  ) {
    return this.features.updateModel(id, input, request.user.userId);
  }
}

@ApiTags('Shop features')
@Controller('shops')
export class ShopFeatureController {
  constructor(private readonly features: ShopFeatureService) {}

  @Get('me/features')
  @UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
  @Roles(Role.Shopkeeper)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Read effective feature access for the signed-in shop',
  })
  own(@Req() request: { user: PanelIdentity }) {
    return this.features.getShopFeatures(request.user.shopId!);
  }

  @Patch('me/features')
  @UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
  @Roles(Role.Shopkeeper)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Set or reset shop feature overrides' })
  updateOwn(
    @Req() request: { user: PanelIdentity },
    @Body() input: ShopFeatureOverridesDto,
  ) {
    return this.features.updateOverrides(
      request.user.shopId!,
      input.overrides,
      request.user.userId,
    );
  }

  @Get(':shopId/features')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SuperAdmin)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Read effective feature access for a shop (super admin)',
  })
  get(@Param('shopId', ParseUUIDPipe) shopId: string) {
    return this.features.getShopFeatures(shopId);
  }

  @Patch(':shopId/features')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SuperAdmin)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Set or reset shop feature overrides (super admin)',
  })
  update(
    @Param('shopId', ParseUUIDPipe) shopId: string,
    @Body() input: ShopFeatureOverridesDto,
    @Req() request: { user: PanelIdentity },
  ) {
    return this.features.updateOverrides(
      shopId,
      input.overrides,
      request.user.userId,
    );
  }

  @Patch(':shopId/business-model')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SuperAdmin)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Assign or clear a shop business model' })
  assignModel(
    @Param('shopId', ParseUUIDPipe) shopId: string,
    @Body() input: AssignShopModelDto,
    @Req() request: { user: PanelIdentity },
  ) {
    return this.features.assignModel(
      shopId,
      input.businessModelId,
      request.user.userId,
    );
  }
}

@ApiTags('Shop policies')
@ApiBearerAuth()
@Controller('operating-policy')
@UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
@Roles(Role.Shopkeeper, Role.SuperAdmin)
export class OperatingPolicyController {
  constructor(private readonly features: ShopFeatureService) {}
  private resolve(target: string, user: PanelIdentity) {
    if (user.role === Role.Shopkeeper && target === 'me' && user.shopId)
      return { id: user.shopId, model: false };
    if (user.role === Role.SuperAdmin) {
      const [kind, id, ...extra] = target.split('.');
      if (!extra.length && ['shop', 'model'].includes(kind) && isUUID(id))
        return { id, model: kind === 'model' };
    }
    throw new ForbiddenException('Policy access denied');
  }
  @Get(':target')
  read(@Param('target') target: string, @Req() req: { user: PanelIdentity }) {
    return this.features.operatingPolicy(this.resolve(target, req.user));
  }
  @Patch(':target')
  write(
    @Param('target') target: string,
    @Req() req: { user: PanelIdentity },
    @Body() input: OperatingPolicyDto,
  ) {
    return this.features.operatingPolicy(this.resolve(target, req.user), {
      input,
      actorId: req.user.userId,
    });
  }
}

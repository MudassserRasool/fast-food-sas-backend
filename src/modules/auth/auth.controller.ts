import { ResetRequestDto, ResetPasswordDto } from './dto/panel-auth.dto';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/constants/access';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import {
  Body,
  Controller,
  Get,
  Patch,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { AuthService, type PanelIdentity } from './auth.service';
import { OwnProfileDto, PanelLoginDto, RefreshDto } from './dto/panel-auth.dto';

@ApiTags('Panel authentication')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('login')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({ summary: 'Sign in to a management panel (public)' })
  login(@Body() input: PanelLoginDto) {
    return this.auth.login(input.email, input.password);
  }

  @Post('refresh')
  @ApiOperation({ summary: 'Rotate a panel refresh token (public)' })
  refresh(@Body() input: RefreshDto) {
    return this.auth.refresh(input.refreshToken);
  }

  @Get('shop/profile')
  @UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
  @Roles(Role.Shopkeeper)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Read the authenticated shopkeeper profile' })
  ownProfile(@Req() request: { user: PanelIdentity }) {
    return this.auth.ownProfile(request.user);
  }

  @Patch('shop/profile')
  @UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
  @Roles(Role.Shopkeeper)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update the authenticated shop name' })
  updateOwnProfile(
    @Req() request: { user: PanelIdentity },
    @Body() input: OwnProfileDto,
  ) {
    return this.auth.updateOwnProfile(request.user, input.name);
  }

  @Get('admin/session')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SuperAdmin)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Read the authenticated administrator session' })
  adminSession(@Req() request: { user: PanelIdentity }) {
    return this.auth.ownProfile(request.user);
  }

  @Post('admin/shops/:shopId/password-setup')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SuperAdmin)
  @ApiBearerAuth()
  @Header('Cache-Control', 'no-store')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiOperation({ summary: 'Generate a one-time shopkeeper password code' })
  issueShopkeeperSetup(
    @Param('shopId', ParseUUIDPipe) shopId: string,
    @Body() input: ResetRequestDto,
  ) {
    return this.auth.issueShopkeeperSetup(shopId, input.email);
  }

  @Post('password-reset/request')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiOperation({ summary: 'Request a password reset email (public)' })
  requestReset(@Body() input: ResetRequestDto) {
    return this.auth.requestPasswordReset(input.email);
  }

  @Post('password-reset/complete')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiOperation({ summary: 'Complete a password reset (public)' })
  resetPassword(@Body() input: ResetPasswordDto) {
    return this.auth.resetPassword(input.token, input.password);
  }

  @Post('logout')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Revoke all sessions for the authenticated panel user',
  })
  logout(@Req() request: { user: PanelIdentity }) {
    return this.auth.logout(request.user);
  }
}

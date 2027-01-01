import { Body, Controller, Header, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { StaffSessionGuard } from './staff-session.guard';
import { StaffService } from './staff.service';
import type { StaffSessionIdentity } from './staff.types';
import { ChangeStaffPasswordDto, StaffLoginDto } from './staff.dto';
import { AllowStaffPasswordSetup } from './staff-password-setup.decorator';

@ApiTags('Staff authentication')
@Controller('staff-auth')
export class StaffAuthController {
  constructor(private readonly staff: StaffService) {}

  @Post('login')
  @Header('Cache-Control', 'no-store')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({
    summary: 'Sign in with a shop-scoped staff username and password',
  })
  login(@Body() input: StaffLoginDto) {
    return this.staff.login(input.shopSlug, input.username, input.password);
  }

  @Post('password')
  @AllowStaffPasswordSetup()
  @UseGuards(StaffSessionGuard)
  @ApiBearerAuth()
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiOperation({
    summary: 'Change a staff password, including first login setup',
  })
  changePassword(
    @Req() request: { user: StaffSessionIdentity },
    @Body() input: ChangeStaffPasswordDto,
  ) {
    return this.staff.changePassword(
      request.user,
      input.currentPassword,
      input.newPassword,
    );
  }

  @Post('logout')
  @AllowStaffPasswordSetup()
  @UseGuards(StaffSessionGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Revoke the active staff session' })
  logout(@Req() request: { user: StaffSessionIdentity }) {
    return this.staff.logout(request.user);
  }
}

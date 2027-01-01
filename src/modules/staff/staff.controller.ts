import {
  Body,
  Controller,
  Get,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import { FeatureGuard } from '../../common/guards/feature.guard';
import { StaffSessionGuard } from './staff-session.guard';
import { StaffService } from './staff.service';
import type { StaffSessionIdentity } from './staff.types';
import { ShopFeature } from '../shop-feature/shop-feature.constants';
import {
  CorrectionRequestDto,
  LeaveRequestDto,
  MonthQueryDto,
  PunchDto,
  StartBreakDto,
} from './staff.dto';

@ApiTags('Staff portal')
@ApiBearerAuth()
@UseGuards(StaffSessionGuard, FeatureGuard)
@RequiresFeature(ShopFeature.staffAttendance)
@Controller('staff')
export class StaffController {
  constructor(private readonly staff: StaffService) {}

  @Get('me')
  @ApiOperation({ summary: 'Read own staff profile and current schedule' })
  async me(@Req() request: { user: StaffSessionIdentity }) {
    const [profile, summary] = await Promise.all([
      this.staff.ownProfile(request.user),
      request.user.permissions.includes('attendance.self')
        ? this.staff.summary(request.user)
        : Promise.resolve(null),
    ]);
    return { ...profile, summary };
  }

  @Get('me/summary')
  @ApiOperation({
    summary: 'Read attendance and target hours for one Karachi month',
  })
  summary(
    @Req() request: { user: StaffSessionIdentity },
    @Query() query: MonthQueryDto,
  ) {
    return this.staff.summary(request.user, query.month);
  }

  @Get('me/leave')
  @ApiOperation({ summary: 'Read own leave requests and current balances' })
  leave(@Req() request: { user: StaffSessionIdentity }) {
    return this.staff.ownLeaveRequests(request.user);
  }

  @Get('me/leave-types')
  @ApiOperation({
    summary: 'Read active leave types available to the employee',
  })
  leaveTypes(@Req() request: { user: StaffSessionIdentity }) {
    return this.staff.ownLeaveTypes(request.user);
  }

  @Get('me/attendance')
  @ApiOperation({
    summary: 'Read own punches and correction history for a month',
  })
  attendance(
    @Req() request: { user: StaffSessionIdentity },
    @Query() query: MonthQueryDto,
  ) {
    return this.staff.ownAttendance(request.user, query.month);
  }

  @Post('me/punches')
  @ApiOperation({
    summary: 'Punch in or out with one-time GPS radius verification',
  })
  punch(
    @Req() request: { user: StaffSessionIdentity },
    @Body() input: PunchDto,
  ) {
    return this.staff.punch(request.user, input);
  }

  @Post('me/corrections')
  @ApiOperation({
    summary:
      'Request an attendance correction with an attempted time and reason',
  })
  correction(
    @Req() request: { user: StaffSessionIdentity },
    @Body() input: CorrectionRequestDto,
  ) {
    return this.staff.requestCorrection(request.user, input);
  }

  @Post('me/breaks/start')
  @ApiOperation({ summary: 'Start a configured break using server time' })
  startBreak(
    @Req() request: { user: StaffSessionIdentity },
    @Body() input: StartBreakDto,
  ) {
    return this.staff.startBreak(request.user, input.breakKey);
  }

  @Post('me/breaks/end')
  @ApiOperation({
    summary: 'End a break using server time and configured limits',
  })
  endBreak(@Req() request: { user: StaffSessionIdentity }) {
    return this.staff.endBreak(request.user);
  }

  @Post('me/leave')
  @ApiOperation({ summary: 'Apply for scheduled leave' })
  requestLeave(
    @Req() request: { user: StaffSessionIdentity },
    @Body() input: LeaveRequestDto,
  ) {
    return this.staff.requestLeave(request.user, input);
  }
}

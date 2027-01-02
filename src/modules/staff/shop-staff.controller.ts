import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FeatureGuard } from '../../common/guards/feature.guard';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/constants/access';
import type { PanelIdentity } from '../auth/auth.service';
import { ShopFeature } from '../shop-feature/shop-feature.constants';
import { StaffService } from './staff.service';
import {
  AttendanceQueryDto,
  BreakDecisionDto,
  CorrectionDecisionDto,
  CreateLeaveTypeDto,
  CreateStaffDto,
  CreateStaffRoleDto,
  LeaveDecisionDto,
  LocationSettingsDto,
  RecoverMissedBreakDto,
  StaffLeaveAllowanceDto,
  UpdateLeaveTypeDto,
  UpdateStaffDto,
  UpdateStaffRoleDto,
} from './staff.dto';

@ApiTags('Shop staff')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, TenantGuard, FeatureGuard)
@Roles(Role.Shopkeeper)
@RequiresFeature(ShopFeature.staffAttendance)
@Controller('shop/staff')
export class ShopStaffController {
  constructor(private readonly staff: StaffService) {}

  private shop(request: { user: PanelIdentity }) {
    if (!request.user.shopId)
      throw new ForbiddenException('Shop owner identity has no shop id');
    return { shopId: request.user.shopId, ownerId: request.user.userId };
  }

  @Get()
  @ApiOperation({ summary: 'List staff accounts for the authenticated shop' })
  list(@Req() request: { user: PanelIdentity }) {
    return this.staff.listStaff(this.shop(request).shopId);
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Create a staff account and issue one-time credentials',
  })
  async create(
    @Req() request: { user: PanelIdentity },
    @Body() input: CreateStaffDto,
  ) {
    const { shopId, ownerId } = this.shop(request);
    return this.staff.createStaff(
      shopId,
      ownerId,
      input,
      await this.staff.shopSlug(shopId),
    );
  }

  @Patch(':staffId')
  @ApiOperation({
    summary: 'Update a staff profile, role, overrides or schedule',
  })
  update(
    @Req() request: { user: PanelIdentity },
    @Param('staffId', ParseUUIDPipe) staffId: string,
    @Body() input: UpdateStaffDto,
  ) {
    const { shopId, ownerId } = this.shop(request);
    return this.staff.updateStaff(shopId, ownerId, staffId, input);
  }

  @Post(':staffId/credentials/reset')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Reset staff credentials and revoke active sessions',
  })
  async reset(
    @Req() request: { user: PanelIdentity },
    @Param('staffId', ParseUUIDPipe) staffId: string,
  ) {
    const { shopId, ownerId } = this.shop(request);
    return this.staff.resetCredentials(
      shopId,
      ownerId,
      staffId,
      await this.staff.shopSlug(shopId),
    );
  }

  @Get('roles')
  roles(@Req() request: { user: PanelIdentity }) {
    return this.staff.listRoles(this.shop(request).shopId);
  }

  @Post('roles')
  createRole(
    @Req() request: { user: PanelIdentity },
    @Body() input: CreateStaffRoleDto,
  ) {
    const { shopId, ownerId } = this.shop(request);
    return this.staff.createRole(shopId, ownerId, input);
  }

  @Patch('roles/:roleId')
  updateRole(
    @Req() request: { user: PanelIdentity },
    @Param('roleId', ParseUUIDPipe) roleId: string,
    @Body() input: UpdateStaffRoleDto,
  ) {
    const { shopId, ownerId } = this.shop(request);
    return this.staff.updateRole(shopId, ownerId, roleId, input);
  }

  @Get('attendance')
  attendance(
    @Req() request: { user: PanelIdentity },
    @Query() query: AttendanceQueryDto,
  ) {
    return this.staff.listAttendance(
      this.shop(request).shopId,
      query.startDate,
      query.endDate,
      query.staffId,
    );
  }

  @Post('attendance/corrections/:id/decision')
  decideCorrection(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: CorrectionDecisionDto,
  ) {
    const { shopId, ownerId } = this.shop(request);
    return this.staff.decideCorrection(shopId, ownerId, id, input);
  }

  @Post('attendance/breaks/:id/decision')
  decideBreak(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: BreakDecisionDto,
  ) {
    const { shopId, ownerId } = this.shop(request);
    return this.staff.decideBreak(shopId, ownerId, id, input);
  }

  @Post('attendance/breaks/:id/recover')
  recoverMissedBreak(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: RecoverMissedBreakDto,
  ) {
    const { shopId, ownerId } = this.shop(request);
    return this.staff.recoverMissedBreak(shopId, ownerId, id, input);
  }

  @Get('attendance/location')
  location(@Req() request: { user: PanelIdentity }) {
    return this.staff.getLocation(this.shop(request).shopId);
  }

  @Put('attendance/location')
  setLocation(
    @Req() request: { user: PanelIdentity },
    @Body() input: LocationSettingsDto,
  ) {
    const { shopId, ownerId } = this.shop(request);
    return this.staff.setLocation(shopId, ownerId, input);
  }

  @Get('leave-types')
  leaveTypes(@Req() request: { user: PanelIdentity }) {
    return this.staff.listLeaveTypes(this.shop(request).shopId);
  }

  @Post('leave-types')
  createLeaveType(
    @Req() request: { user: PanelIdentity },
    @Body() input: CreateLeaveTypeDto,
  ) {
    const { shopId, ownerId } = this.shop(request);
    return this.staff.createLeaveType(shopId, ownerId, input);
  }

  @Patch('leave-types/:typeId')
  updateLeaveType(
    @Req() request: { user: PanelIdentity },
    @Param('typeId', ParseUUIDPipe) typeId: string,
    @Body() input: UpdateLeaveTypeDto,
  ) {
    const { shopId, ownerId } = this.shop(request);
    return this.staff.updateLeaveType(shopId, ownerId, typeId, input);
  }

  @Get('leave')
  leave(@Req() request: { user: PanelIdentity }) {
    return this.staff.listLeaveRequests(this.shop(request).shopId);
  }

  @Get(':staffId/leave-balances')
  leaveBalances(
    @Req() request: { user: PanelIdentity },
    @Param('staffId', ParseUUIDPipe) staffId: string,
  ) {
    return this.staff.leaveBalances(this.shop(request).shopId, staffId);
  }

  @Put(':staffId/leave-types/:leaveTypeId/allowance')
  setLeaveAllowance(
    @Req() request: { user: PanelIdentity },
    @Param('staffId', ParseUUIDPipe) staffId: string,
    @Param('leaveTypeId', ParseUUIDPipe) leaveTypeId: string,
    @Body() input: StaffLeaveAllowanceDto,
  ) {
    const { shopId, ownerId } = this.shop(request);
    return this.staff.setLeaveAllowance(
      shopId,
      ownerId,
      staffId,
      leaveTypeId,
      input,
    );
  }

  @Post('leave/:requestId/decision')
  decideLeave(
    @Req() request: { user: PanelIdentity },
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @Body() input: LeaveDecisionDto,
  ) {
    const { shopId, ownerId } = this.shop(request);
    return this.staff.decideLeave(shopId, ownerId, requestId, input);
  }
}

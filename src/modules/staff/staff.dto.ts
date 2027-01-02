import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsUUID,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsLatitude,
  IsLongitude,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { STAFF_PERMISSION_KEYS } from './staff.constants';

export class StaffLoginDto {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  shopSlug!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(64)
  username!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  password!: string;
}

export class ChangeStaffPasswordDto {
  @IsString()
  @MinLength(8)
  @MaxLength(200)
  currentPassword!: string;

  @IsString()
  @MinLength(12)
  @MaxLength(200)
  newPassword!: string;
}

export class StaffScheduleDto {
  @IsIn(['fixed', 'monthly_target', 'flexible'])
  scheduleType!: 'fixed' | 'monthly_target' | 'flexible';

  @IsInt()
  @Min(0)
  @Max(100000)
  monthlyTargetMinutes!: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1440)
  dailyFallbackMinutes?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1439)
  startMinute?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1439)
  endMinute?: number;

  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(7, { each: true })
  workDays!: number[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => StaffBreakRuleDto)
  breakRules?: StaffBreakRuleDto[];
}

export class StaffBreakRuleDto {
  @IsString()
  @Matches(/^[a-z0-9_-]{2,40}$/)
  key!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name!: string;

  @IsBoolean()
  paid!: boolean;

  @IsInt()
  @Min(0)
  @Max(1440)
  limitMinutes!: number;

  @IsIn(['deduct', 'warn', 'review'])
  excessPolicy!: 'deduct' | 'warn' | 'review';
}

export class PermissionOverrideDto {
  @IsIn(STAFF_PERMISSION_KEYS)
  permission!: (typeof STAFF_PERMISSION_KEYS)[number];

  @IsIn(['allow', 'deny'])
  effect!: 'allow' | 'deny';
}

export class CreateStaffDto {
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  displayName!: string;

  @IsString()
  @Matches(/^[a-zA-Z0-9._-]{3,64}$/)
  username!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @ArrayUnique()
  @Matches(/^[0-9a-f-]{36}$/i, { each: true })
  roleIds!: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(STAFF_PERMISSION_KEYS.length)
  @ValidateNested({ each: true })
  @Type(() => PermissionOverrideDto)
  permissionOverrides?: PermissionOverrideDto[];

  @ValidateNested()
  @Type(() => StaffScheduleDto)
  schedule!: StaffScheduleDto;

  @IsOptional()
  @IsBoolean()
  locationExempt?: boolean;
}

export class UpdateStaffDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  displayName?: string;

  @IsOptional()
  @IsIn(['active', 'disabled'])
  status?: 'active' | 'disabled';

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ArrayUnique()
  @Matches(/^[0-9a-f-]{36}$/i, { each: true })
  roleIds?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(STAFF_PERMISSION_KEYS.length)
  @ValidateNested({ each: true })
  @Type(() => PermissionOverrideDto)
  permissionOverrides?: PermissionOverrideDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => StaffScheduleDto)
  schedule?: StaffScheduleDto;

  @IsOptional()
  @IsBoolean()
  locationExempt?: boolean;
}

export class CreateStaffRoleDto {
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9_-]{1,39}$/)
  roleKey!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name!: string;

  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(STAFF_PERMISSION_KEYS.length)
  @IsIn(STAFF_PERMISSION_KEYS, { each: true })
  permissions!: string[];
}

export class UpdateStaffRoleDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(STAFF_PERMISSION_KEYS.length)
  @IsIn(STAFF_PERMISSION_KEYS, { each: true })
  permissions?: string[];
}

export class PunchDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  startNextShift?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsLatitude()
  latitude?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsLongitude()
  longitude?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class CorrectionRequestDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  originalPunchId?: string;

  @ApiProperty({ enum: ['clock_in', 'clock_out'] })
  @IsIn(['clock_in', 'clock_out'])
  punchType!: 'clock_in' | 'clock_out';

  @ApiProperty({ format: 'date-time' })
  @IsDateString()
  attemptedAt!: string;

  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsLatitude()
  latitude?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsLongitude()
  longitude?: number;
}

export class CorrectionDecisionDto {
  @ApiProperty({ enum: ['approve', 'reject'] })
  @IsIn(['approve', 'reject'])
  decision!: 'approve' | 'reject';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class StartBreakDto {
  @IsString()
  @Matches(/^[a-z0-9_-]{2,40}$/)
  breakKey!: string;
}

export class BreakDecisionDto {
  @IsIn(['approve', 'reject'])
  decision!: 'approve' | 'reject';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class RecoverMissedBreakDto {
  @IsDateString()
  endedAt!: string;

  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}

export class CreateLeaveTypeDto {
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name!: string;

  @IsIn(['monthly', 'annual'])
  period!: 'monthly' | 'annual';

  @IsInt()
  @Min(0)
  @Max(100000)
  allowanceMinutes!: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100000)
  carryForwardMinutes?: number;

  @IsOptional()
  @IsBoolean()
  creditScheduledHours?: boolean;
}

export class UpdateLeaveTypeDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100000)
  allowanceMinutes?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100000)
  carryForwardMinutes?: number;

  @IsOptional()
  @IsBoolean()
  creditScheduledHours?: boolean;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class StaffLeaveAllowanceDto {
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100000)
  allowanceOverrideMinutes?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100000)
  carryForwardOverrideMinutes?: number | null;
}

export class LeaveRequestDto {
  @Matches(/^[0-9a-f-]{36}$/i)
  leaveTypeId!: string;

  @IsDateString({ strict: true })
  startDate!: string;

  @IsDateString({ strict: true })
  endDate!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100000)
  requestedMinutes?: number;
}

export class LeaveDecisionDto {
  @IsIn(['approve', 'reject'])
  decision!: 'approve' | 'reject';

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100000)
  paidMinutes?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100000)
  unpaidMinutes?: number;

  @IsOptional()
  @IsBoolean()
  extraPaidException?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class LocationSettingsDto {
  @IsLatitude()
  latitude!: number;

  @IsLongitude()
  longitude!: number;

  @IsInt()
  @Min(10)
  @Max(50000)
  radiusMeters!: number;
}

export class MonthQueryDto {
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  month?: string;
}

export class AttendanceQueryDto {
  @IsDateString({ strict: true })
  startDate!: string;

  @IsDateString({ strict: true })
  endDate!: string;

  @IsOptional()
  @Matches(/^[0-9a-f-]{36}$/i)
  staffId?: string;
}

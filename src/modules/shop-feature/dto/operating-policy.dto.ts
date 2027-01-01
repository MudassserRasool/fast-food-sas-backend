import { IsIn, IsInt, IsOptional, IsBoolean, Min, Max } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class OperatingPolicyDto {
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1439)
  cutoff_minutes?: number | null;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1440)
  reserve_minutes?: number | null;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1440)
  hold_minutes?: number | null;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsIn(['acceptance', 'completion'])
  deduct_at?: string | null;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsIn(['block', 'approval', 'warn'])
  below_cost?: string | null;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsBoolean()
  allow_shortage?: boolean | null;
}
export const policyKeys = [
  'cutoff_minutes',
  'reserve_minutes',
  'hold_minutes',
  'deduct_at',
  'below_cost',
  'allow_shortage',
] as const;

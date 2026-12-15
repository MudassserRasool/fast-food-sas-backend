import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsEnum, IsOptional } from 'class-validator';
import { SuspensionMode } from '../../../common/constants/shop-state';

export class UpdatePlatformSettingsDto {
  @ApiProperty({ enum: SuspensionMode, required: false })
  @IsOptional()
  @IsEnum(SuspensionMode)
  defaultSuspensionMode?: SuspensionMode;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsBoolean()
  twilioReady?: boolean;
}

import { ApiProperty } from '@nestjs/swagger';
import { OmitType, PartialType } from '@nestjs/swagger';
import {
  IsEnum,
  IsIn,
  Matches,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { CreateShopDto } from './create-shop.dto';
import {
  DomainStatus,
  OtpMethod,
  SuspensionMode,
} from '../../../common/constants/shop-state';

export class UpdateShopDto extends PartialType(
  OmitType(CreateShopDto, ['shopkeeperEmail'] as const),
) {
  @ApiProperty({ required: false })
  @IsOptional()
  @Matches(/^#[0-9a-fA-F]{6}$/)
  accentColor?: string;

  @ApiProperty({
    enum: ['restaurant', 'grocery', 'electronics'],
    required: false,
  })
  @IsOptional()
  @IsIn(['restaurant', 'grocery', 'electronics'])
  storeTheme?: 'restaurant' | 'grocery' | 'electronics';

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  address?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  paymentInstructions?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsUUID()
  notificationToneId?: string;

  @ApiProperty({ enum: OtpMethod, required: false })
  @IsOptional()
  @IsEnum(OtpMethod)
  otpMethod?: OtpMethod;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(253)
  customDomain?: string;

  @ApiProperty({ enum: DomainStatus, required: false })
  @IsOptional()
  @IsEnum(DomainStatus)
  domainStatus?: DomainStatus;

  @ApiProperty({ enum: SuspensionMode, required: false, nullable: true })
  @IsOptional()
  @IsEnum(SuspensionMode)
  suspensionModeOverride?: SuspensionMode | null;
}

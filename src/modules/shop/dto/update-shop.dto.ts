import { ApiProperty, OmitType, PartialType } from '@nestjs/swagger';
import {
  IsEnum,
  Matches,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { CreateShopDto } from './create-shop.dto';
import {
  DomainStatus,
  OtpMethod,
  StoreTheme,
  SuspensionMode,
} from '../../../common/constants/shop-state';

export class UpdateShopDto extends PartialType(
  OmitType(CreateShopDto, ['shopkeeperEmail'] as const),
) {
  @ApiProperty({ required: false })
  @IsOptional()
  @Matches(/^#[0-9a-fA-F]{6}$/)
  accentColor?: string;

  @ApiProperty({ enum: StoreTheme, required: false })
  @ValidateIf((_shop, value) => value !== undefined)
  @IsEnum(StoreTheme)
  storeTheme?: StoreTheme;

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

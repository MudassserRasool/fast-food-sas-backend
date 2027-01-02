import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class ProductComboComponentDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  productId!: string;

  @ApiProperty({
    minimum: 0.001,
    maximum: 1000000,
    description: 'Product units; up to three decimal places.',
  })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  @Max(1000000)
  quantity!: number;
}

export class ProductComboSizeDto {
  @ApiProperty({
    format: 'uuid',
    description: 'Stable selection ID supplied by the catalog client.',
  })
  @IsUUID()
  id!: string;

  @ApiProperty({ minLength: 1, maxLength: 80 })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @ApiProperty({ minimum: -10000000, maximum: 10000000 })
  @IsInt()
  @Min(-10000000)
  @Max(10000000)
  priceDeltaMinor!: number;

  @ApiProperty()
  @IsBoolean()
  default!: boolean;

  @ApiProperty({ type: [ProductComboComponentDto], minItems: 1, maxItems: 100 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ProductComboComponentDto)
  components!: ProductComboComponentDto[];

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class ProductComboAddonDto {
  @ApiProperty({
    format: 'uuid',
    description: 'Stable selection ID supplied by the catalog client.',
  })
  @IsUUID()
  id!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  productId!: string;

  @ApiProperty({ minLength: 1, maxLength: 120 })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiProperty({
    minimum: 0.001,
    maximum: 1000000,
    description:
      'Product units per selected add-on; up to three decimal places.',
  })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  @Max(1000000)
  quantity!: number;

  @ApiProperty({ minimum: 0, maximum: 10000000 })
  @IsInt()
  @Min(0)
  @Max(10000000)
  priceMinor!: number;

  @ApiProperty({ minimum: 1, maximum: 20, default: 1 })
  @IsInt()
  @Min(1)
  @Max(20)
  maxQuantity!: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class ProductComboDto {
  @ApiProperty({ minLength: 1, maxLength: 120 })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ default: true })
  @IsBoolean()
  active!: boolean;

  @ApiProperty({ type: [ProductComboSizeDto], minItems: 1, maxItems: 20 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ProductComboSizeDto)
  sizes!: ProductComboSizeDto[];

  @ApiPropertyOptional({
    type: [ProductComboAddonDto],
    maxItems: 100,
    default: [],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ProductComboAddonDto)
  addOns?: ProductComboAddonDto[];
}

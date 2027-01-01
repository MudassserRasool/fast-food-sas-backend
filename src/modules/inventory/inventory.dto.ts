import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class PackDto {
  @ApiProperty() @IsString() @Matches(/\S/) @MaxLength(60) name!: string;
  @ApiProperty() @IsInt() @Min(1) @Max(1_000_000_000) units!: number;
}
export class IngredientDto {
  @ApiProperty() @IsUUID() itemId!: string;
  @ApiProperty() @IsInt() @Min(1) @Max(1_000_000_000) quantity!: number;
}
export class ItemDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  barcode?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^[0-9]{0,12}$/) plu?: string;
  @ApiProperty() @IsIn(['piece', 'kg', 'liter']) unit!:
    'piece' | 'kg' | 'liter';
  @ApiProperty() @IsIn(['finished', 'raw']) kind!: 'finished' | 'raw';
  @ApiProperty() @IsInt() @Min(1) @Max(1_000_000_000) minimum!: number;
  @ApiProperty({ type: [Number] })
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(30)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(1_000_000_000, { each: true })
  quickQuantities!: number[];
  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  lowStock?: number | null;
  @ApiProperty() @IsBoolean() onlineEnabled!: boolean;
  @ApiProperty() @IsBoolean() posEnabled!: boolean;
  @ApiProperty() @IsInt() @Min(0) @Max(10_000_000) posPriceMinor!: number;
  @ApiProperty()
  @IsIn(['automatic', 'recipe', 'manual', 'unspecified'])
  costMode!: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000_000)
  manualCostMinor?: number | null;
  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString({ strict: true })
  pausedUntil?: string | null;
  @ApiProperty() @IsBoolean() pausedIndefinitely!: boolean;
  @ApiProperty({ type: [PackDto] })
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => PackDto)
  packs!: PackDto[];
  @ApiProperty({ type: [IngredientDto] })
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => IngredientDto)
  ingredients!: IngredientDto[];
}
export class MovementDto {
  @ApiProperty() @IsUUID() productId!: string;
  @ApiProperty()
  @IsIn(['purchase', 'opening', 'damage', 'expiry', 'adjustment'])
  kind!: 'purchase' | 'opening' | 'damage' | 'expiry' | 'adjustment';
  @ApiProperty()
  @IsInt()
  @Min(-1_000_000_000)
  @Max(1_000_000_000)
  quantityDelta!: number;
  @ApiProperty()
  @IsInt()
  @Min(-1_000_000_000)
  @Max(1_000_000_000)
  valueDeltaMinor!: number;
  @ApiProperty() @IsString() @Matches(/\S/) @MaxLength(160) reference!: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  expiresOn?: string;
}

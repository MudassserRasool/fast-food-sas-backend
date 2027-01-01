import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
  ValidateIf,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PaginationDto } from '../../../common/dto/pagination.dto';

const SAFE_INTEGER = Number.MAX_SAFE_INTEGER;
const MAX_QUANTITY = 1_000_000_000;

export class ListSuppliersDto extends PaginationDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(160)
  search?: string;
}

export class CreateSupplierDto {
  @ApiProperty()
  @IsString()
  @MaxLength(160)
  name!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(40)
  phone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;

  @ApiPropertyOptional({ description: 'Signed balance in PKR paisa.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(-SAFE_INTEGER)
  @Max(SAFE_INTEGER)
  openingBalanceMinor?: number;
}

export class UpdateSupplierDto {
  @ApiPropertyOptional()
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsString()
  @MaxLength(160)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(40)
  phone?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string | null;
}

export class SupplierPurchaseLineDto {
  @ApiProperty()
  @IsUUID()
  productId!: string;

  @ApiProperty()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_QUANTITY)
  quantity!: number;

  @ApiProperty({ description: 'Line cost in PKR paisa.' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(SAFE_INTEGER)
  totalMinor!: number;

  @ApiPropertyOptional({ format: 'date' })
  @IsOptional()
  @IsDateString({ strict: true })
  expiresOn?: string;
}

export class CreateSupplierPurchaseDto {
  @ApiProperty()
  @IsString()
  @MaxLength(120)
  reference!: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  purchasedAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;

  @ApiProperty({ type: [SupplierPurchaseLineDto] })
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => SupplierPurchaseLineDto)
  lines!: SupplierPurchaseLineDto[];
}

export class RecordSupplierPaymentDto {
  @ApiProperty()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(SAFE_INTEGER)
  amountMinor!: number;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  paidAt?: string;

  @ApiPropertyOptional({ default: 'cash' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  method?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  reference?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

export class SupplierReturnLineDto {
  @ApiProperty()
  @IsUUID()
  productId!: string;

  @ApiProperty()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_QUANTITY)
  quantity!: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

export class CreateSupplierReturnDto {
  @ApiProperty()
  @IsUUID()
  supplierId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  purchaseId?: string;

  @ApiProperty()
  @IsString()
  @MaxLength(1000)
  reason!: string;

  @ApiProperty({ type: [SupplierReturnLineDto] })
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => SupplierReturnLineDto)
  lines!: SupplierReturnLineDto[];
}

export class SupplierReturnHandoverLineDto {
  @ApiProperty()
  @IsUUID()
  lineId!: string;

  @ApiProperty()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_QUANTITY)
  quantity!: number;
}

export class HandoverSupplierReturnDto {
  @ApiProperty({ type: [SupplierReturnHandoverLineDto] })
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => SupplierReturnHandoverLineDto)
  lines!: SupplierReturnHandoverLineDto[];
}

export class CreateSupplierReturnSettlementDto {
  @ApiProperty()
  @IsUUID()
  lineId!: string;

  @ApiProperty({ enum: ['replacement', 'refund', 'credit', 'rejected'] })
  @IsIn(['replacement', 'refund', 'credit', 'rejected'])
  kind!: 'replacement' | 'refund' | 'credit' | 'rejected';

  @ApiPropertyOptional({
    description:
      'Required for replacement. For rejection, use zero to release an unhanded claim.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_QUANTITY)
  quantity?: number;

  @ApiPropertyOptional({
    description: 'Required for refund and credit, in PKR paisa.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(SAFE_INTEGER)
  amountMinor?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  reference?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

export class ReceiveSupplierReplacementDto {
  @ApiProperty()
  @IsUUID()
  settlementId!: string;

  @ApiProperty()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_QUANTITY)
  quantity!: number;

  @ApiProperty({ description: 'Replacement stock value in PKR paisa.' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(SAFE_INTEGER)
  totalMinor!: number;

  @ApiProperty()
  @IsString()
  @MaxLength(120)
  reference!: string;

  @ApiPropertyOptional({ format: 'date' })
  @IsOptional()
  @IsDateString({ strict: true })
  expiresOn?: string;
}

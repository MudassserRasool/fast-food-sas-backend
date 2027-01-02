import { ApiPropertyOptional, PickType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

const MAX_MINOR = 2_000_000_000;
const MAX_QUANTITY = 2_000_000_000;

export class PosDiscountDto {
  @IsIn(['amount', 'percent'])
  kind!: 'amount' | 'percent';

  @IsInt()
  @Min(0)
  @Max(MAX_MINOR)
  value!: number;
}

export class PosLineDto {
  @IsUUID()
  productId!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_QUANTITY)
  quantity?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_MINOR)
  amountMinor?: number;

  @IsOptional()
  @ValidateNested()
  @Type(() => PosDiscountDto)
  discount?: PosDiscountDto;
}

export class PosTenderDto {
  @IsIn(['cash', 'online', 'qr'])
  method!: 'cash' | 'online' | 'qr';

  @IsInt()
  @Min(1)
  @Max(MAX_MINOR)
  amountMinor!: number;
}

export class CreatePosSaleDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => PosLineDto)
  lines!: PosLineDto[];

  @ApiPropertyOptional({ enum: ['delivery', 'takeaway'] })
  @IsOptional()
  @IsIn(['delivery', 'takeaway'])
  fulfillmentMode?: 'delivery' | 'takeaway';

  @IsOptional()
  @IsUUID()
  customerId?: string;

  @IsOptional()
  @IsUUID()
  khataCustomerId?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => PosDiscountDto)
  discount?: PosDiscountDto;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => PosTenderDto)
  tenders?: PosTenderDto[];

  @IsOptional()
  @IsBoolean()
  applyAdvance?: boolean;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  belowCostApprovalReason?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  shortageReason?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  creditApprovalReason?: string;

  @IsOptional()
  @IsUUID()
  creditApprovalId?: string;
}

export class PosReturnLineDto {
  @IsUUID()
  saleLineId!: string;

  @IsInt()
  @Min(1)
  @Max(MAX_QUANTITY)
  quantity!: number;

  @IsBoolean()
  restock!: boolean;

  @IsOptional()
  @IsIn(['resellable', 'supplier_claim', 'wastage'])
  disposition?: 'resellable' | 'supplier_claim' | 'wastage';

  @IsOptional()
  @IsUUID()
  supplierId?: string;

  @IsOptional()
  @IsUUID()
  purchaseId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class ReturnPosSaleDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => PosReturnLineDto)
  lines!: PosReturnLineDto[];

  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason!: string;

  @IsOptional()
  @IsIn(['cash', 'online', 'qr', 'credit'])
  refundMethod?: 'cash' | 'online' | 'qr' | 'credit';

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  approvalReason?: string;
}

export class CollectPosSaleDto {
  @IsInt()
  @Min(1)
  @Max(MAX_MINOR)
  amountMinor!: number;

  @IsIn(['cash', 'online', 'qr'])
  method!: 'cash' | 'online' | 'qr';
}

export class SettleRunningBillDto {
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => PosTenderDto)
  tenders!: PosTenderDto[];
}

export class CancelRunningBillDto {
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason!: string;

  @IsIn(['unused', 'wasted'])
  disposition!: 'unused' | 'wasted';

  @IsOptional()
  @IsIn(['cash', 'online', 'qr'])
  refundMethod?: 'cash' | 'online' | 'qr';
}

export class CheckoutHeldDto extends PickType(CreatePosSaleDto, [
  'tenders',
  'applyAdvance',
  'belowCostApprovalReason',
  'creditApprovalId',
  'shortageReason',
] as const) {}
export class UpdatePosSettingsDto {
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  staffDiscountPercent?: number;

  @IsInt()
  @Min(0)
  @Max(3650)
  returnWindowDays!: number;
}

export class ExchangePosSaleDto extends ReturnPosSaleDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => PosLineDto)
  replacementLines!: PosLineDto[];

  @IsOptional()
  @IsUUID()
  customerId?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => PosTenderDto)
  tenders?: PosTenderDto[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  creditApprovalReason?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  belowCostApprovalReason?: string;

  @IsOptional()
  @IsUUID()
  creditApprovalId?: string;
}

export class ListPosDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  page = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 30;
}

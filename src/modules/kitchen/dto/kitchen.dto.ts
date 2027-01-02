import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsIn,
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
import { Type } from 'class-transformer';

export class PaymentPolicyDto {
  @IsIn(['online', 'pos'])
  orderType!: 'online' | 'pos';

  @IsIn(['before_preparation', 'after_service', 'partial_advance'])
  timing!: 'before_preparation' | 'after_service' | 'partial_advance';

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  advancePercent?: number;
}

export class UpdateKitchenSettingsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(2)
  @ValidateNested({ each: true })
  @Type(() => PaymentPolicyDto)
  policies!: PaymentPolicyDto[];
}

export class TicketStateDto {
  @IsIn(['preparing', 'ready', 'cancelled'])
  state!: 'preparing' | 'ready' | 'cancelled';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class DiningAreaDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @IsOptional()
  @IsInt()
  @Min(-10000)
  @Max(10000)
  sortOrder?: number;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class DiningTableDto {
  @IsUUID()
  areaId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @IsInt()
  @Min(1)
  @Max(100)
  seats!: number;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class OpenTableDto {
  @IsInt()
  @Min(1)
  @Max(100)
  guestCount!: number;

  @IsOptional()
  @IsUUID()
  waiterUserId?: string;
}

export class TableBillItemDto {
  @IsUUID()
  productId!: string;

  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  @Max(100000)
  quantity!: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class AddTableItemsDto {
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  idempotencyKey!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(80)
  @ValidateNested({ each: true })
  @Type(() => TableBillItemDto)
  items!: TableBillItemDto[];
}

export class CancelTableItemDto {
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason!: string;

  @IsIn(['unused', 'wasted'])
  disposition!: 'unused' | 'wasted';
}

export class RequestTableItemCancellationDto {
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason!: string;
}

export class ReviewTableItemCancellationDto {
  @IsIn(['approved', 'rejected'])
  status!: 'approved' | 'rejected';

  @IsOptional()
  @IsIn(['unused', 'wasted'])
  disposition?: 'unused' | 'wasted';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  decisionReason?: string;
}

export class TableDepositDto {
  @IsString()
  @MinLength(8)
  @MaxLength(100)
  idempotencyKey!: string;

  @IsIn(['cash', 'online', 'qr'])
  method!: 'cash' | 'online' | 'qr';

  @IsInt()
  @Min(1)
  amountMinor!: number;

  @IsOptional()
  @IsUUID()
  shiftId?: string;
}

export class RefundTableDepositDto {
  @IsString()
  @MinLength(8)
  @MaxLength(100)
  idempotencyKey!: string;

  @IsInt()
  @Min(1)
  amountMinor!: number;

  @IsUUID()
  shiftId!: string;
}

export class AssignWaiterDto {
  @IsOptional()
  @IsUUID()
  waiterUserId?: string | null;
}

export class TransferTableDto {
  @IsUUID()
  targetTableId!: string;
}

export class MergeTableDto {
  @IsUUID()
  targetSessionId!: string;
}

export class BillSplitItemDto {
  @IsUUID()
  billItemId!: string;

  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  @Max(100000)
  quantity!: number;
}

export class BillSplitShareDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  label!: string;

  @IsInt()
  @Min(0)
  @Max(100000000)
  amountMinor!: number;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BillSplitItemDto)
  items?: BillSplitItemDto[];
}

export class CreateBillSplitsDto {
  @IsIn(['equal', 'by_item', 'custom'])
  method!: 'equal' | 'by_item' | 'custom';

  @IsOptional()
  @IsInt()
  @Min(2)
  @Max(20)
  count?: number;

  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => BillSplitShareDto)
  shares!: BillSplitShareDto[];
}

export class TableAdjustmentDto {
  @IsInt()
  @Min(0)
  discountMinor!: number;

  @IsInt()
  @Min(-99)
  @Max(99)
  roundingMinor!: number;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  belowCostApprovalReason?: string;
}

export class SharePaymentDto {
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  idempotencyKey!: string;

  @IsIn(['cash', 'online', 'qr', 'credit'])
  method!: 'cash' | 'online' | 'qr' | 'credit';

  @IsInt()
  @Min(1)
  @Max(100000000)
  amountMinor!: number;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;

  @IsOptional()
  @IsUUID()
  shiftId?: string;

  @IsOptional()
  @IsUUID()
  customerId?: string;

  @IsOptional()
  @IsUUID()
  creditApprovalId?: string;
}

export class ConfirmSharePaymentDto {
  @IsIn(['confirmed', 'rejected', 'voided'])
  status!: 'confirmed' | 'rejected' | 'voided';

  @IsOptional()
  @IsUUID()
  registerEntryId?: string;

  @IsOptional()
  @IsUUID()
  khataEntryId?: string;
}

export class AddTicketItemsDto {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  roundKey!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

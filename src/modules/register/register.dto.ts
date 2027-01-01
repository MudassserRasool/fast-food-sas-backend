import {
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
} from 'class-validator';

const MAX_MINOR = 2_000_000_000;

export class CreateRegisterDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;
}

export class UpdateRegisterDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class OpenShiftDto {
  @IsInt()
  @Min(0)
  @Max(MAX_MINOR)
  openingCashMinor!: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class CloseShiftDto {
  @IsInt()
  @Min(0)
  @Max(MAX_MINOR)
  countedCashMinor!: number;

  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  note!: string;
}

export class HandoverDto extends CloseShiftDto {}

export class ReceiveHandoverDto {
  @IsInt()
  @Min(0)
  @Max(MAX_MINOR)
  receivedCashMinor!: number;
}

export class ReviewReconciliationDto {
  @IsIn(['shift', 'handover', 'waiter_handover'])
  entityType!: 'shift' | 'handover' | 'waiter_handover';

  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  resolution!: string;
}

export class CreateExpenseCategoryDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @IsIn(['cash', 'bank', 'either'])
  fundingSource!: 'cash' | 'bank' | 'either';

  @IsBoolean()
  approvalRequired!: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_MINOR)
  maxAmountMinor?: number | null;
}

export class UpdateExpenseCategoryDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @IsIn(['cash', 'bank', 'either'])
  fundingSource?: 'cash' | 'bank' | 'either';

  @IsOptional()
  @IsBoolean()
  approvalRequired?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_MINOR)
  maxAmountMinor?: number | null;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class CreateExpenseDto {
  @IsUUID()
  categoryId!: string;

  @IsInt()
  @Min(1)
  @Max(MAX_MINOR)
  amountMinor!: number;

  @IsIn(['cash', 'bank'])
  fundingSource!: 'cash' | 'bank';

  @IsOptional()
  @IsUUID()
  shiftId?: string;

  @IsOptional()
  @IsBoolean()
  emergencyException?: boolean;

  @IsOptional()
  @IsBoolean()
  paidImmediately?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(180)
  receiptReference?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  reason!: string;
}

export class ReviewExpenseDto {
  @IsIn(['approve', 'reject', 'resolve'])
  decision!: 'approve' | 'reject' | 'resolve';

  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  note!: string;
}

export class PayExpenseDto {
  @IsOptional()
  @IsUUID()
  shiftId?: string;

  @IsOptional()
  @IsString()
  receiptReference?: string;
}

export class RecoverExpenseDto {
  @IsOptional()
  @IsUUID()
  shiftId?: string;

  @IsInt()
  @Min(1)
  @Max(MAX_MINOR)
  amountMinor!: number;

  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  note!: string;
}

export class CreateWaiterHandoverDto {
  @IsUUID()
  shiftId!: string;

  @IsInt()
  @Min(1)
  @Max(MAX_MINOR)
  declaredAmountMinor!: number;
}

export class VerifyWaiterHandoverDto {
  @IsUUID()
  shiftId!: string;

  @IsInt()
  @Min(0)
  @Max(MAX_MINOR)
  receivedAmountMinor!: number;
}

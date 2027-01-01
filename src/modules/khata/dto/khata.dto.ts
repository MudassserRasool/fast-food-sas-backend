import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export class CreateKhataCustomerDto {
  @ApiProperty()
  @IsString()
  name!: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  phone?: string | null;

  @ApiPropertyOptional({ minimum: 0, description: 'Integer paisa' })
  @IsOptional()
  @IsInt()
  @Min(0)
  creditLimitMinor?: number;
}

export class UpdateKhataCustomerDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  name?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  phone?: string | null;

  @ApiPropertyOptional({ minimum: 0, description: 'Integer paisa' })
  @IsOptional()
  @IsInt()
  @Min(0)
  creditLimitMinor?: number;
}

export class OpeningBalanceDto {
  @ApiProperty({ enum: ['debit', 'credit'] })
  @IsIn(['debit', 'credit'])
  side!: 'debit' | 'credit';

  @ApiProperty({ minimum: 1, description: 'Integer paisa' })
  @IsInt()
  @Min(1)
  amountMinor!: number;

  @ApiProperty()
  @IsString()
  reason!: string;
}

export class MergeRequestDto {
  @ApiProperty()
  @IsUUID()
  targetCustomerId!: string;

  @ApiProperty({
    description: 'Identity verification performed before requesting the merge',
  })
  @IsString()
  verificationNote!: string;
}

export class MergeDecisionDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  reason?: string;
}

export class OwnerPinDto {
  @ApiProperty({ minLength: 6, maxLength: 6, pattern: '^\\d{6}$' })
  @IsString()
  pin!: string;

  @ApiPropertyOptional({ minLength: 6, maxLength: 6, pattern: '^\\d{6}$' })
  @IsOptional()
  @IsString()
  currentPin?: string;
}

export class CreditPinApprovalDto {
  @ApiProperty({ minLength: 6, maxLength: 6, pattern: '^\\d{6}$' })
  @IsString()
  pin!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  reason?: string;
}

export class CreateCreditSaleItemDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  productId?: string;

  @ApiProperty()
  @IsString()
  name!: string;

  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  quantity!: number;

  @ApiProperty({ minimum: 0, description: 'Net line total in integer paisa' })
  @IsInt()
  @Min(0)
  netMinor!: number;
}

export class CreditApprovalRequestDto {
  @ApiProperty()
  @IsUUID()
  customerId!: string;

  @ApiProperty()
  @IsString()
  invoiceRef!: string;

  @ApiProperty({ minimum: 1, description: 'Invoice total in integer paisa' })
  @IsInt()
  @Min(1)
  totalMinor!: number;

  @ApiProperty({
    minimum: 0,
    description: 'Amount settled outside Khata in integer paisa',
  })
  @IsInt()
  @Min(0)
  collectedMinor!: number;

  @ApiProperty({ type: [CreateCreditSaleItemDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateCreditSaleItemDto)
  items!: CreateCreditSaleItemDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  applyAdvance?: boolean;

  @ApiProperty()
  @IsString()
  reason!: string;
}

export class CollectionDto {
  @ApiProperty()
  @IsUUID()
  customerId!: string;

  @ApiProperty({ minimum: 1, description: 'Integer paisa' })
  @IsInt()
  @Min(1)
  amountMinor!: number;

  @ApiPropertyOptional({ enum: ['cash', 'online', 'qr'], default: 'cash' })
  @IsOptional()
  @IsIn(['cash', 'online', 'qr'])
  method?: 'cash' | 'online' | 'qr';

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  invoiceIds?: string[];

  @ApiPropertyOptional({
    description:
      'Confirm allocation of selected-invoice excess to other debt before creating any advance',
  })
  @IsOptional()
  @IsBoolean()
  confirmExcessAllocation?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  note?: string;
}

export class ReturnLineDto {
  @ApiProperty()
  @IsUUID()
  invoiceItemId!: string;

  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  @Max(1000000)
  quantity!: number;

  @ApiProperty({ enum: ['resellable', 'supplier_claim', 'wastage'] })
  @IsIn(['resellable', 'supplier_claim', 'wastage'])
  disposition!: 'resellable' | 'supplier_claim' | 'wastage';
}

export class ReturnDto {
  @ApiProperty({ type: [ReturnLineDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReturnLineDto)
  items!: ReturnLineDto[];

  @ApiProperty()
  @IsString()
  reason!: string;
}

export class LinkOnlineCustomerDto {
  @ApiProperty()
  @IsUUID()
  customerId!: string;
}

export class CreateCreditSaleInput {
  shopId!: string;
  customerId!: string;
  invoiceRef!: string;
  items!: CreateCreditSaleItemDto[];
  totalMinor!: number;
  collectedMinor!: number;
  actorId!: string;
  applyAdvance?: boolean;
  creditApprovalId?: string;
}

export class CreditSaleOptionsDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  applyAdvance?: boolean;
}

import {
  IsIn,
  IsInt,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  IsOptional,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class PaymentTransitionDto {
  @ApiProperty({ enum: ['confirm', 'not_received'] })
  @IsIn(['confirm', 'not_received'])
  action!: 'confirm' | 'not_received';
}

export class AttachPaymentProofDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  uploadId!: string;
}

export class RecordOrderPaymentDto {
  @IsIn(['confirm']) action!: 'confirm';
  @IsInt() @Min(1) @Max(1_000_000_000) amountMinor!: number;
  @IsIn(['cash', 'online', 'qr']) method!: 'cash' | 'online' | 'qr';
  @IsString() @MinLength(1) @MaxLength(160) reference!: string;
  @IsString() @MinLength(8) @MaxLength(128) idempotencyKey!: string;
  @IsOptional() @IsUUID() shiftId?: string;
}

import { IsIn, IsUUID } from 'class-validator';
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

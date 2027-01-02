import { Type } from 'class-transformer';
import {
  IsUUID,
  IsInt,
  Min,
  IsArray,
  ValidateNested,
  ArrayMaxSize,
} from 'class-validator';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import { OrderStatus } from '../order.constants';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class RejectionWasteDto {
  @ApiProperty() @IsUUID() sourceLineId!: string;
  @ApiProperty() @IsUUID() productId!: string;
  @ApiProperty() @IsUUID() itemId!: string;
  @ApiProperty() @IsInt() @Min(0) quantity!: number;
}
export class OrderTransitionDto {
  @ApiProperty({
    enum: [OrderStatus.InProgress, OrderStatus.Done, OrderStatus.Rejected],
  })
  @IsEnum(OrderStatus)
  status!: OrderStatus;

  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  rejectionReason?: string;

  @ApiPropertyOptional({ type: [RejectionWasteDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5000)
  @ValidateNested({ each: true })
  @Type(() => RejectionWasteDto)
  waste?: RejectionWasteDto[];
}

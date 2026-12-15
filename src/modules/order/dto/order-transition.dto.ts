import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import { OrderStatus } from '../order.constants';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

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
}

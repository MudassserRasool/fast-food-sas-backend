import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';

export class PickupStatusDto {
  @ApiProperty({ enum: ['ready', 'collected'] })
  @IsIn(['ready', 'collected'])
  pickupStatus!: 'ready' | 'collected';
}

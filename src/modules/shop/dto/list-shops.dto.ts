import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsOptional } from 'class-validator';
import { PaginationDto } from '../../../common/dto/pagination.dto';
import { ShopStatus } from '../../../common/constants/access';

export class ListShopsDto extends PaginationDto {
  @ApiProperty({ enum: ShopStatus, required: false })
  @IsOptional()
  @IsEnum(ShopStatus)
  status?: ShopStatus;
}

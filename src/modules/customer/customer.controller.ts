import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiTags } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsUUID,
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { CustomerService } from './customer.service';
import { CustomerAuthGuard } from '../../common/guards/customer-auth.guard';
import type { CustomerIdentity } from './customer.service';

class CartComboAddOnDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  optionId!: string;

  @ApiProperty()
  @IsInt()
  @Min(1)
  @Max(1000)
  quantity!: number;
}

class CartComboSelectionDto {
  @ApiProperty({ required: false, format: 'uuid' })
  @IsOptional()
  @IsUUID()
  sizeId?: string;

  @ApiProperty({ type: [CartComboAddOnDto] })
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => CartComboAddOnDto)
  addOns!: CartComboAddOnDto[];
}

class CartItemDto {
  @ApiProperty()
  @IsUUID()
  productId!: string;

  @ApiProperty()
  @IsInt()
  @Min(1)
  @Max(1000000000)
  quantity!: number;

  @IsOptional()
  @IsIn(['piece', 'kg', 'liter'])
  unit?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000000000)
  minimum?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000000000)
  amountMinor?: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  name?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsNumber()
  @Min(0)
  unitPrice?: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsInt()
  @Min(0)
  prepTimeMinutes?: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  image?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsNumber()
  @Min(0)
  previousUnitPrice?: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsBoolean()
  unavailable?: boolean;

  @ApiProperty({ required: false, type: () => CartComboSelectionDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => CartComboSelectionDto)
  combo?: CartComboSelectionDto;
}

class SaveCartDto {
  @ApiProperty({ type: [CartItemDto] })
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => CartItemDto)
  items!: CartItemDto[];
}

@ApiTags('Customers')
@ApiBearerAuth()
@UseGuards(CustomerAuthGuard)
@Controller('customers')
export class CustomerController {
  constructor(private readonly customers: CustomerService) {}

  @Get('me')
  me(@Req() request: { user: CustomerIdentity }) {
    return this.customers.me(request.user);
  }

  @Get('me/cart')
  cart(@Req() request: { user: CustomerIdentity }) {
    return this.customers.cart(request.user);
  }

  @Post('me/cart')
  saveCart(
    @Req() request: { user: CustomerIdentity },
    @Body() input: SaveCartDto,
  ) {
    return this.customers.saveCart(request.user, input.items);
  }

  @Post('logout')
  logout(@Req() request: { user: CustomerIdentity }) {
    return this.customers.logout(request.user);
  }
}

import { ApiProperty } from '@nestjs/swagger';
import {
  IsEmail,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export class CreateShopDto {
  @ApiProperty()
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  @MaxLength(100)
  slug!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  ownerName!: string;

  @ApiProperty()
  @IsString()
  @MaxLength(30)
  phone!: string;

  @ApiProperty()
  @IsString()
  @MaxLength(30)
  whatsappNumber!: string;

  @ApiProperty()
  @IsEmail()
  email!: string;

  @ApiProperty({
    required: false,
    description: 'Create an owner account that signs in through password reset',
  })
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  shopkeeperEmail?: string;
}

import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class RequestOtpDto {
  @IsString()
  @MinLength(7)
  @MaxLength(30)
  phone!: string;
}

export class VerifyOtpDto {
  @IsString()
  @MinLength(7)
  @MaxLength(30)
  phone!: string;

  @IsString()
  @MinLength(6)
  @MaxLength(6)
  code!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;
}

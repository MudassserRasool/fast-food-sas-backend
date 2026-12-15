import { Body, Controller, Ip, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { OtpService } from './otp.service';
import { RequestOtpDto, VerifyOtpDto } from './otp.dto';

@ApiTags('Customer OTP')
@Controller('public/shops/:slug/otp')
export class OtpController {
  constructor(private readonly otp: OtpService) {}

  @Post('request')
  @ApiOperation({ summary: 'Request a customer verification code' })
  request(
    @Param('slug') slug: string,
    @Body() input: RequestOtpDto,
    @Ip() ip: string,
  ) {
    return this.otp.requestForSlug(slug, input.phone, ip || 'unknown');
  }

  @Post('verify')
  @ApiOperation({
    summary: 'Verify a customer code and create a shop-scoped session',
  })
  verify(@Param('slug') slug: string, @Body() input: VerifyOtpDto) {
    return this.otp.verifyForSlug(slug, input.phone, input.code, input.name);
  }
}

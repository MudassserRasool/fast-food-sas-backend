import { Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CustomerService } from './customer.service';
import { CustomerAuthGuard } from '../../common/guards/customer-auth.guard';
import type { CustomerIdentity } from './customer.service';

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

  @Post('logout')
  logout(@Req() request: { user: CustomerIdentity }) {
    return this.customers.logout(request.user);
  }
}

import { FeatureGuard } from '../../common/guards/feature.guard';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import {
  OperationalGuard,
  StaffAction,
  StaffPaymentAction,
} from '../../common/guards/operational.guard';
import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  Res,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { CustomerAuthGuard } from '../../common/guards/customer-auth.guard';
import { OptionalCustomerAuthGuard } from '../../common/guards/optional-customer-auth.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/constants/access';
import type { PanelIdentity } from '../auth/auth.service';
import type { CustomerIdentity } from '../customer/customer.service';
import { OrderService } from './order.service';
import { CheckoutDto } from './dto/checkout.dto';
import { EstimateDto } from './dto/estimate.dto';
import { ListOrdersDto } from './dto/list-orders.dto';
import { OrderTransitionDto } from './dto/order-transition.dto';
import {
  AttachPaymentProofDto,
  PaymentTransitionDto,
  RecordOrderPaymentDto,
} from './dto/payment-transition.dto';
import { UploadPaymentProofDto } from './dto/upload-payment-proof.dto';
import { PickupStatusDto } from './dto/pickup-status.dto';

@ApiTags('Orders')
@Controller()
export class OrderController {
  constructor(private readonly orders: OrderService) {}

  @Post('public/shops/:slug/payment-proofs')
  @UseGuards(OptionalCustomerAuthGuard)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 5 * 1024 * 1024, files: 1 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  uploadProof(
    @Param('slug') slug: string,
    @Body() input: UploadPaymentProofDto,
    @UploadedFile()
    file: { buffer: Buffer; mimetype: string; size: number } | undefined,
    @Req() request: { user?: CustomerIdentity },
  ) {
    return this.orders.uploadProof(
      slug,
      input.phone,
      input.name,
      file,
      request.user,
    );
  }

  @Post('public/shops/:slug/orders')
  @UseGuards(OptionalCustomerAuthGuard)
  checkout(
    @Param('slug') slug: string,
    @Headers('idempotency-key') key: string,
    @Body() input: CheckoutDto,
    @Req() request: { user?: CustomerIdentity },
  ) {
    return this.orders.checkout(slug, key ?? '', input, request.user);
  }

  @Get('public/orders/:id/status')
  @UseGuards(OptionalCustomerAuthGuard)
  guestStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('x-guest-order-token') token: string,
    @Req() request: { user?: CustomerIdentity },
  ) {
    if (request.user) return this.orders.customerOrderById(request.user, id);
    return this.orders.guestStatus(id, token);
  }

  @Post('public/orders/:id/payment-proofs')
  @UseGuards(OptionalCustomerAuthGuard)
  attachProof(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: AttachPaymentProofDto,
    @Headers('x-guest-order-token') token: string,
    @Req() request: { user?: CustomerIdentity },
  ) {
    return this.orders.attachReplacementProof(
      id,
      input.uploadId,
      request.user,
      token,
    );
  }

  @Get('public/payment-proofs/:token')
  async proof(@Param('token') token: string, @Res() response: Response) {
    const image = await this.orders.paymentProof(token);
    response.type(image[0] === 0xff ? 'image/jpeg' : 'image/png').send(image);
  }

  @StaffAction('orders.read')
  @Get('orders')
  @UseGuards(OperationalGuard, TenantGuard, FeatureGuard)
  @RequiresFeature('onlineOrders')
  @Roles(Role.Shopkeeper)
  @ApiBearerAuth()
  list(@Req() request: { user: PanelIdentity }, @Query() query: ListOrdersDto) {
    return this.orders.listOrders(request.user.shopId!, query);
  }

  @StaffAction('orders.read')
  @Get('orders/:id')
  @UseGuards(OperationalGuard, TenantGuard, FeatureGuard)
  @RequiresFeature('onlineOrders')
  @Roles(Role.Shopkeeper)
  @ApiBearerAuth()
  detail(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.orders.getShopOrder(request.user.shopId!, id);
  }

  @StaffAction('orders.manage')
  @Patch('orders/:id/status')
  @UseGuards(OperationalGuard, TenantGuard, FeatureGuard)
  @RequiresFeature('onlineOrders')
  @Roles(Role.Shopkeeper)
  @ApiBearerAuth()
  transition(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: OrderTransitionDto,
  ) {
    return this.orders.transitionOrder(
      request.user.shopId!,
      id,
      input.status,
      input.rejectionReason,
      request.user.userId,
      input.waste,
    );
  }

  @StaffAction('orders.manage')
  @Patch('orders/:id/pickup-status')
  @UseGuards(OperationalGuard, TenantGuard, FeatureGuard)
  @RequiresFeature('onlineOrders')
  @Roles(Role.Shopkeeper)
  @ApiBearerAuth()
  pickupStatus(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: PickupStatusDto,
  ) {
    return this.orders.transitionPickupStatus(
      request.user.shopId!,
      id,
      input.pickupStatus,
      request.user.userId,
    );
  }

  @StaffAction('orders.manage')
  @Patch('orders/:id/estimate')
  @UseGuards(OperationalGuard, TenantGuard, FeatureGuard)
  @RequiresFeature('onlineOrders')
  @Roles(Role.Shopkeeper)
  @ApiBearerAuth()
  estimate(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: EstimateDto,
  ) {
    return this.orders.setEstimate(
      request.user.shopId!,
      id,
      input.minutes,
      request.user.userId,
    );
  }

  @StaffAction('orders.manage')
  @Post('orders/:id/estimate/reset')
  @UseGuards(OperationalGuard, TenantGuard, FeatureGuard)
  @RequiresFeature('onlineOrders')
  @Roles(Role.Shopkeeper)
  @ApiBearerAuth()
  resetEstimate(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.orders.setEstimate(
      request.user.shopId!,
      id,
      null,
      request.user.userId,
    );
  }

  @StaffPaymentAction()
  @Patch('orders/:id/payment')
  @UseGuards(OperationalGuard, TenantGuard, FeatureGuard)
  @RequiresFeature('onlineOrders')
  @Roles(Role.Shopkeeper)
  @ApiBearerAuth()
  payment(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: PaymentTransitionDto,
  ) {
    return this.orders.transitionPayment(
      request.user.shopId!,
      id,
      input.action,
      request.user.userId,
    );
  }

  @Post('orders/:id/guest-access/revoke')
  @UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
  @Roles(Role.Shopkeeper)
  @ApiBearerAuth()
  revokeGuest(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.orders.revokeGuestAccess(
      request.user.shopId!,
      id,
      request.user.userId,
    );
  }

  @Get('customers/me/orders')
  @UseGuards(CustomerAuthGuard)
  @ApiBearerAuth()
  customerOrders(
    @Req() request: { user: CustomerIdentity },
    @Query() query: ListOrdersDto,
  ) {
    return this.orders.customerOrders(request.user, query.page, query.limit);
  }

  @StaffAction('payments.confirm')
  @Post('orders/:id/payments')
  @UseGuards(OperationalGuard, TenantGuard, FeatureGuard)
  @RequiresFeature('onlineOrders')
  @Roles(Role.Shopkeeper)
  @ApiBearerAuth()
  recordPayment(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: RecordOrderPaymentDto,
  ) {
    return this.orders.recordPayment(
      request.user.shopId!,
      id,
      request.user.userId,
      input,
    );
  }
}

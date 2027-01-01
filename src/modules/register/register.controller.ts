import {
  OperationalGuard,
  StaffAction,
} from '../../common/guards/operational.guard';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import type { Response } from 'express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { FeatureGuard } from '../../common/guards/feature.guard';
import { ShopFeature } from '../shop-feature/shop-feature.constants';
import type { PanelIdentity } from '../auth/auth.service';
import { RegisterService } from './register.service';
import {
  CloseShiftDto,
  CreateExpenseCategoryDto,
  CreateExpenseDto,
  CreateRegisterDto,
  CreateWaiterHandoverDto,
  HandoverDto,
  OpenShiftDto,
  PayExpenseDto,
  ReceiveHandoverDto,
  RecoverExpenseDto,
  ReviewExpenseDto,
  ReviewReconciliationDto,
  UpdateExpenseCategoryDto,
  UpdateRegisterDto,
  VerifyWaiterHandoverDto,
} from './register.dto';

type PanelRequest = { user: PanelIdentity };

@ApiTags('Registers')
@ApiBearerAuth()
@UseGuards(OperationalGuard, TenantGuard, FeatureGuard)
@RequiresFeature(ShopFeature.cashReconciliation)
@Controller()
export class RegisterController {
  constructor(private readonly registers: RegisterService) {}

  @StaffAction('register.use')
  @Get('registers')
  list(@Req() request: PanelRequest) {
    return this.registers.listRegisters(
      request.user.shopId!,
      request.user.userId,
    );
  }

  @Post('registers')
  create(@Req() request: PanelRequest, @Body() input: CreateRegisterDto) {
    return this.registers.createRegister(
      request.user.shopId!,
      request.user.userId,
      input.name,
    );
  }

  @Patch('registers/:registerId')
  update(
    @Req() request: PanelRequest,
    @Param('registerId', ParseUUIDPipe) registerId: string,
    @Body() input: UpdateRegisterDto,
  ) {
    return this.registers.updateRegister(
      request.user.shopId!,
      request.user.userId,
      registerId,
      input,
    );
  }

  @StaffAction('register.use')
  @Post('registers/:registerId/shifts')
  openShift(
    @Req() request: PanelRequest,
    @Param('registerId', ParseUUIDPipe) registerId: string,
    @Body() input: OpenShiftDto,
  ) {
    return this.registers.openShift(
      request.user.shopId!,
      request.user.userId,
      registerId,
      input,
    );
  }

  @StaffAction('register.use')
  @Get('register-shifts/:shiftId/movements')
  movements(
    @Req() request: PanelRequest,
    @Param('shiftId', ParseUUIDPipe) shiftId: string,
  ) {
    return this.registers.listRegisterMovements(request.user.shopId!, shiftId);
  }

  @StaffAction('register.use')
  @Post('register-shifts/:shiftId/close')
  closeShift(
    @Req() request: PanelRequest,
    @Param('shiftId', ParseUUIDPipe) shiftId: string,
    @Body() input: CloseShiftDto,
  ) {
    return this.registers.closeShift(
      request.user.shopId!,
      request.user.userId,
      shiftId,
      input,
    );
  }

  @StaffAction('register.use')
  @Post('register-shifts/:shiftId/handover')
  handover(
    @Req() request: PanelRequest,
    @Param('shiftId', ParseUUIDPipe) shiftId: string,
    @Body() input: HandoverDto,
  ) {
    return this.registers.handover(
      request.user.shopId!,
      request.user.userId,
      shiftId,
      input,
    );
  }

  @StaffAction('register.use')
  @Post('cash-handovers/:handoverId/receive')
  receiveHandover(
    @Req() request: PanelRequest,
    @Param('handoverId', ParseUUIDPipe) handoverId: string,
    @Body() input: ReceiveHandoverDto,
  ) {
    return this.registers.receiveHandover(
      request.user.shopId!,
      request.user.userId,
      handoverId,
      input.receivedCashMinor,
    );
  }

  @StaffAction('register.use')
  @Get('register-reconciliation')
  reconciliation(@Req() request: PanelRequest) {
    return this.registers.listReconciliation(
      request.user.shopId!,
      request.user.userId,
    );
  }

  @Post('register-reconciliation/:entityId/review')
  review(
    @Req() request: PanelRequest,
    @Param('entityId', ParseUUIDPipe) entityId: string,
    @Body() input: ReviewReconciliationDto,
  ) {
    return this.registers.reviewReconciliation(
      request.user.shopId!,
      request.user.userId,
      input.entityType,
      entityId,
      input.resolution,
    );
  }
}

@ApiTags('Expenses')
@ApiBearerAuth()
@UseGuards(OperationalGuard, TenantGuard, FeatureGuard)
@RequiresFeature(ShopFeature.expenses)
@Controller('expenses')
export class ExpenseController {
  constructor(private readonly registers: RegisterService) {}

  @StaffAction('expenses.submit')
  @Get('categories')
  categories(@Req() request: PanelRequest) {
    return this.registers.listExpenseCategories(request.user.shopId!);
  }

  @Post('categories')
  createCategory(
    @Req() request: PanelRequest,
    @Body() input: CreateExpenseCategoryDto,
  ) {
    return this.registers.createExpenseCategory(
      request.user.shopId!,
      request.user.userId,
      input,
    );
  }

  @Patch('categories/:categoryId')
  updateCategory(
    @Req() request: PanelRequest,
    @Param('categoryId', ParseUUIDPipe) categoryId: string,
    @Body() input: UpdateExpenseCategoryDto,
  ) {
    return this.registers.updateExpenseCategory(
      request.user.shopId!,
      request.user.userId,
      categoryId,
      input,
    );
  }

  @StaffAction('expenses.submit')
  @Get()
  list(@Req() request: PanelRequest) {
    return this.registers.listExpenses(
      request.user.shopId!,
      request.user.userId,
    );
  }

  @StaffAction('expenses.submit')
  @Post()
  create(@Req() request: PanelRequest, @Body() input: CreateExpenseDto) {
    return this.registers.createExpense(
      request.user.shopId!,
      request.user.userId,
      input,
    );
  }

  @Post(':expenseId/review')
  review(
    @Req() request: PanelRequest,
    @Param('expenseId', ParseUUIDPipe) expenseId: string,
    @Body() input: ReviewExpenseDto,
  ) {
    return this.registers.reviewExpense(
      request.user.shopId!,
      request.user.userId,
      expenseId,
      input,
    );
  }

  @Post(':expenseId/pay')
  pay(
    @Req() request: PanelRequest,
    @Param('expenseId', ParseUUIDPipe) expenseId: string,
    @Body() input: PayExpenseDto,
  ) {
    return this.registers.payExpense(
      request.user.shopId!,
      request.user.userId,
      expenseId,
      input,
    );
  }

  @Post(':expenseId/recover')
  recover(
    @Req() request: PanelRequest,
    @Param('expenseId', ParseUUIDPipe) expenseId: string,
    @Body() input: RecoverExpenseDto,
  ) {
    return this.registers.recoverExpense(
      request.user.shopId!,
      request.user.userId,
      expenseId,
      input,
    );
  }

  @StaffAction('expenses.submit')
  @Post(':expenseId/attachments')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 10 * 1024 * 1024, files: 1 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  uploadAttachment(
    @Req() request: PanelRequest,
    @Param('expenseId', ParseUUIDPipe) expenseId: string,
    @UploadedFile()
    file:
      | {
          buffer: Buffer;
          mimetype: string;
          originalname: string;
          size: number;
        }
      | undefined,
  ) {
    if (!file) throw new BadRequestException('Choose a receipt file to attach');
    return this.registers.uploadExpenseAttachment(
      request.user.shopId!,
      request.user.userId,
      expenseId,
      file,
    );
  }

  @StaffAction('expenses.submit')
  @Get(':expenseId/attachments/:attachmentId')
  async downloadAttachment(
    @Req() request: PanelRequest,
    @Param('expenseId', ParseUUIDPipe) expenseId: string,
    @Param('attachmentId', ParseUUIDPipe) attachmentId: string,
    @Res() response: Response,
  ) {
    const file = await this.registers.expenseAttachment(
      request.user.shopId!,
      request.user.userId,
      expenseId,
      attachmentId,
    );
    return response.type(file.mimeType).attachment(file.name).send(file.bytes);
  }
}

@ApiTags('Waiter cash')
@ApiBearerAuth()
@UseGuards(OperationalGuard, TenantGuard, FeatureGuard)
@RequiresFeature(ShopFeature.cashReconciliation)
@Controller('waiter-balances')
export class WaiterBalanceController {
  constructor(private readonly registers: RegisterService) {}

  @StaffAction('register.use')
  @Get()
  list(@Req() request: PanelRequest) {
    return this.registers.listWaiterBalances(request.user.shopId!);
  }

  @Post(':waiterId/handovers')
  @StaffAction('register.use')
  handover(
    @Req() request: PanelRequest,
    @Param('waiterId', ParseUUIDPipe) waiterId: string,
    @Body() input: CreateWaiterHandoverDto,
  ) {
    return this.registers.createWaiterHandover(
      request.user.shopId!,
      request.user.userId,
      waiterId,
      input,
    );
  }
}

@ApiTags('Waiter cash')
@ApiBearerAuth()
@UseGuards(OperationalGuard, TenantGuard, FeatureGuard)
@RequiresFeature(ShopFeature.cashReconciliation)
@Controller('waiter-handovers')
export class WaiterHandoverController {
  constructor(private readonly registers: RegisterService) {}

  @StaffAction('register.use')
  @Post(':handoverId/verify')
  verify(
    @Req() request: PanelRequest,
    @Param('handoverId', ParseUUIDPipe) handoverId: string,
    @Body() input: VerifyWaiterHandoverDto,
  ) {
    return this.registers.verifyWaiterHandover(
      request.user.shopId!,
      request.user.userId,
      handoverId,
      input.shiftId,
      input.receivedAmountMinor,
    );
  }
}

import {
  BadRequestException,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { ProductImportService } from './product-import.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/constants/access';
import type { PanelIdentity } from '../auth/auth.service';

@ApiTags('Product import')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
@Roles(Role.Shopkeeper)
@Controller('product-import')
export class ProductImportController {
  constructor(private readonly imports: ProductImportService) {}

  @Get('template')
  @ApiOperation({ summary: 'Download CSV template (shopkeeper)' })
  template(@Res() response: Response) {
    response
      .type('text/csv')
      .attachment('products.csv')
      .send(this.imports.template());
  }

  @Get('prompt')
  @ApiOperation({ summary: 'Get menu conversion prompt (shopkeeper)' })
  prompt() {
    return { prompt: this.imports.prompt() };
  }

  @Post()
  @ApiOperation({ summary: 'Create an import batch (shopkeeper)' })
  create(@Req() request: { user: PanelIdentity }) {
    return this.imports.create(request.user.shopId!);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Read an own import batch (shopkeeper)' })
  get(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.imports.get(request.user.shopId!, id);
  }

  @Post(':id/files/:kind')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 10 * 1024 * 1024, files: 1 },
    }),
  )
  @ApiOperation({ summary: 'Upload CSV or ZIP separately (shopkeeper)' })
  upload(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
    @Param('kind') kind: string,
    @UploadedFile() file?: { buffer: Buffer },
  ) {
    if (!file || (kind !== 'csv' && kind !== 'zip'))
      throw new BadRequestException('Supply a CSV or ZIP file');
    return this.imports.upload(request.user.shopId!, id, kind, file.buffer);
  }

  @Post(':id/validate')
  @ApiOperation({ summary: 'Validate a stored batch (shopkeeper)' })
  validate(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.imports.validate(request.user.shopId!, id);
  }

  @Post(':id/commit')
  @ApiOperation({
    summary: 'Commit eligible validated rows atomically (shopkeeper)',
  })
  commit(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.imports.commit(request.user.shopId!, id);
  }
}

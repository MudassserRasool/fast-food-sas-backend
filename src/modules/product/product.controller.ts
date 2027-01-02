import {
  BadRequestException,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes } from '@nestjs/swagger';
import { ArrangeImagesDto } from './dto/arrange-images.dto';
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Optional,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ProductService } from './product.service';
import { CreateProductDto } from './dto/create-product.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import { ListProductsDto } from './dto/list-products.dto';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/constants/access';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import type { PanelIdentity } from '../auth/auth.service';
import { ComboResolver } from './combo-resolver.service';
import { ProductComboDto } from './dto/product-combo.dto';

@ApiTags('Products')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
@Roles(Role.Shopkeeper)
@Controller('products')
export class ProductController {
  constructor(
    private readonly products: ProductService,
    @Optional() private readonly combos?: ComboResolver,
  ) {}

  @Get()
  @ApiOperation({ summary: 'List own products (shopkeeper)' })
  list(
    @Req() request: { user: PanelIdentity },
    @Query() query: ListProductsDto,
  ) {
    return this.products.list(request.user.shopId!, query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Read an own product (shopkeeper)' })
  get(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.products.get(request.user.shopId!, id);
  }

  @Get(':id/combo')
  @ApiOperation({ summary: 'Read an own product combo configuration' })
  combo(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.combos!.getConfiguration(request.user.shopId!, id);
  }

  @Put(':id/combo')
  @ApiOperation({ summary: 'Replace an own product combo configuration' })
  replaceCombo(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: ProductComboDto,
  ) {
    return this.combos!.replaceConfiguration(request.user.shopId!, id, input);
  }

  @Post()
  @ApiOperation({ summary: 'Create an own product (shopkeeper)' })
  create(
    @Req() request: { user: PanelIdentity },
    @Body() input: CreateProductDto,
  ) {
    return this.products.create(request.user.shopId!, input);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update an own product (shopkeeper)' })
  update(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: UpdateProductDto,
  ) {
    return this.products.update(request.user.shopId!, id, input);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete an own product (shopkeeper)' })
  remove(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.products.remove(request.user.shopId!, id);
  }
  @Post(':id/images')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 5 * 1024 * 1024, files: 1 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Upload an image to an own product (shopkeeper)' })
  uploadImage(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file?: { buffer: Buffer; mimetype: string },
  ) {
    if (!file) throw new BadRequestException('An image is required');
    return this.products.uploadImage(
      request.user.shopId!,
      id,
      file.buffer,
      file.mimetype,
    );
  }

  @Patch(':id/images')
  @ApiOperation({
    summary: 'Reorder images and select the main image (shopkeeper)',
  })
  arrangeImages(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: ArrangeImagesDto,
  ) {
    return this.products.arrangeImages(
      request.user.shopId!,
      id,
      input.ids,
      input.mainId,
    );
  }

  @Delete(':id/images/:imageId')
  @ApiOperation({ summary: 'Delete an own product image (shopkeeper)' })
  removeImage(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
    @Param('imageId', ParseUUIDPipe) imageId: string,
  ) {
    return this.products.removeImage(request.user.shopId!, id, imageId);
  }
}

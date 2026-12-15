import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  Res,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { ProductService } from './product.service';
import { ListProductsDto } from './dto/list-products.dto';

@ApiTags('Public menu')
@Controller('menu')
export class PublicMenuController {
  constructor(private readonly products: ProductService) {}

  @Get(':slug')
  @ApiOperation({ summary: 'Read the active storefront menu (public)' })
  menu(@Param('slug') slug: string, @Query() input: ListProductsDto) {
    return this.products.publicMenu(slug, input);
  }

  @Get(':slug/products/:productId/images/:imageId')
  @ApiOperation({
    summary:
      'Read a product image under the current storefront policy (public)',
  })
  async image(
    @Param('slug') slug: string,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Param('imageId', ParseUUIDPipe) imageId: string,
    @Res() response: Response,
  ) {
    const image = await this.products.publicImage(slug, productId, imageId);
    response.setHeader('Cache-Control', 'no-store');
    response.type(image.mime).send(image.bytes);
  }
}

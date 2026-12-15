import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CategoryService } from './category.service';
import { CreateCategoryDto } from './dto/create-category.dto';
import { UpdateCategoryDto } from './dto/update-category.dto';
import { PaginationDto } from '../../common/dto/pagination.dto';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/constants/access';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import type { PanelIdentity } from '../auth/auth.service';

@ApiTags('Categories')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
@Roles(Role.Shopkeeper)
@Controller('categories')
export class CategoryController {
  constructor(private readonly categories: CategoryService) {}

  @Get()
  @ApiOperation({ summary: 'List own categories (shopkeeper)' })
  list(@Req() request: { user: PanelIdentity }, @Query() query: PaginationDto) {
    return this.categories.list(request.user.shopId!, query.page, query.limit);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Read an own category (shopkeeper)' })
  get(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.categories.get(request.user.shopId!, id);
  }

  @Post()
  @ApiOperation({ summary: 'Create an own category (shopkeeper)' })
  create(
    @Req() request: { user: PanelIdentity },
    @Body() input: CreateCategoryDto,
  ) {
    return this.categories.create(request.user.shopId!, input);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update an own category (shopkeeper)' })
  update(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: UpdateCategoryDto,
  ) {
    return this.categories.update(request.user.shopId!, id, input);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete an own category (shopkeeper)' })
  remove(
    @Req() request: { user: PanelIdentity },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.categories.remove(request.user.shopId!, id);
  }
}

import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
} from '@nestjs/common';
import { BlockedNumberService } from './blocked-number.service';
import { CreateBlockedNumberDto } from './dto/create-blocked-number.dto';
import { UpdateBlockedNumberDto } from './dto/update-blocked-number.dto';

@Controller('blocked-number')
export class BlockedNumberController {
  constructor(private readonly blockedNumberService: BlockedNumberService) {}

  @Post()
  create(@Body() createBlockedNumberDto: CreateBlockedNumberDto) {
    return this.blockedNumberService.create(createBlockedNumberDto);
  }

  @Get()
  findAll() {
    return this.blockedNumberService.findAll();
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.blockedNumberService.findOne(+id);
  }

  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() updateBlockedNumberDto: UpdateBlockedNumberDto,
  ) {
    return this.blockedNumberService.update(+id, updateBlockedNumberDto);
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.blockedNumberService.remove(+id);
  }
}

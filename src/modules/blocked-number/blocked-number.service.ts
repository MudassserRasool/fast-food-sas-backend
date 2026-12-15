import { Injectable } from '@nestjs/common';
import { CreateBlockedNumberDto } from './dto/create-blocked-number.dto';
import { UpdateBlockedNumberDto } from './dto/update-blocked-number.dto';

@Injectable()
export class BlockedNumberService {
  create(createBlockedNumberDto: CreateBlockedNumberDto) {
    return 'This action adds a new blockedNumber';
  }

  findAll() {
    return `This action returns all blockedNumber`;
  }

  findOne(id: number) {
    return `This action returns a #${id} blockedNumber`;
  }

  update(id: number, updateBlockedNumberDto: UpdateBlockedNumberDto) {
    return `This action updates a #${id} blockedNumber`;
  }

  remove(id: number) {
    return `This action removes a #${id} blockedNumber`;
  }
}

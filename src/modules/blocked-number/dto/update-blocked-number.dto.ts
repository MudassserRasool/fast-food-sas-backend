import { PartialType } from '@nestjs/mapped-types';
import { CreateBlockedNumberDto } from './create-blocked-number.dto';

export class UpdateBlockedNumberDto extends PartialType(
  CreateBlockedNumberDto,
) {}

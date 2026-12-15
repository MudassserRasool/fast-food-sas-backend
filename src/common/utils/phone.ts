import { BadRequestException } from '@nestjs/common';
import { parsePhoneNumberFromString } from 'libphonenumber-js';

export function normalizePhone(input: string): string {
  const phone = parsePhoneNumberFromString(input, 'PK');
  if (!phone?.isValid())
    throw new BadRequestException('Enter a valid phone number');
  return phone.number;
}

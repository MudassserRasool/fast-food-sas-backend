import { OmitType } from '@nestjs/swagger';
import { UpdateShopDto } from './update-shop.dto';

export class OwnShopDto extends OmitType(UpdateShopDto, [
  'slug',
  'otpMethod',
  'customDomain',
  'domainStatus',
  'suspensionModeOverride',
  'storeTheme',
] as const) {}

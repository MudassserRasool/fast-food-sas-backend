import { ApiProperty } from '@nestjs/swagger';
import { IsObject } from 'class-validator';

export class ShopFeatureOverridesDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: { oneOf: [{ type: 'boolean' }, { type: 'null' }] },
    example: { pos: true, kitchenDisplay: null },
  })
  @IsObject()
  overrides!: Record<string, unknown>;
}

export class AssignShopModelDto {
  @ApiProperty({ nullable: true, format: 'uuid' })
  businessModelId!: string | null;
}

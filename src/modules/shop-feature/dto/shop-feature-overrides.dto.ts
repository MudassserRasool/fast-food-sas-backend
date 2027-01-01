import { ApiProperty } from '@nestjs/swagger';
import { IsObject, IsUUID, ValidateIf } from 'class-validator';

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
  @ValidateIf((_object, value) => value !== null)
  @IsUUID()
  businessModelId!: string | null;
}

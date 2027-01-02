import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { isUUID } from 'class-validator';
import type { ProductComboDto } from './dto/product-combo.dto';

export type ComboPriceChannel = 'online' | 'pos' | 'table';
export type ComboSelection = {
  sizeId: string;
  addOns?: Array<{ optionId: string; quantity: number }>;
};

export type ComboResolvedLineInput = {
  sourceLineId: string;
  productId: string;
  quantity: number;
  combo?: ComboSelection;
};

export type ComboRecipePart = {
  itemId: string;
  productName: string;
  quantity: number;
};

export type ComboStockPart = {
  productId: string;
  productName: string;
  unit: 'piece' | 'kg' | 'liter';
  unitSize: 1 | 1000;
  costMode: 'automatic' | 'recipe' | 'manual' | 'unspecified';
  manualCostMinor: number | null;
  unitsPerParent: number;
  recipe: ComboRecipePart[];
};

export type ComboSnapshot = {
  productId: string;
  comboName: string;
  catalogVersion: number;
  sizeId: string;
  sizeName: string;
  sizePriceDeltaMinor: number;
  lineQuantity: number;
  unitPriceMinor: number;
  addOns: Array<{
    optionId: string;
    name: string;
    productId: string;
    productName: string;
    quantity: number;
    unitPriceMinor: number;
    componentQuantity: number;
    componentBaseQuantity: number;
  }>;
  components: Array<{
    productId: string;
    productName: string;
    quantity: number;
    baseQuantity: number;
    unit: 'piece' | 'kg' | 'liter';
    source: 'fixed' | 'add_on';
    optionId?: string;
  }>;
  stockParts: ComboStockPart[];
};

export type ComboResolvedLine = {
  sourceLineId: string;
  productId: string;
  productName: string;
  quantity: number;
  unitPriceMinor: number;
  comboSnapshot: ComboSnapshot | null;
  stockParts: ComboStockPart[];
};

type ProductRow = {
  id: string;
  name: string;
  price_minor: number;
  pos_price_minor: number | null;
  unit: string | null;
  cost_mode: string | null;
  manual_cost_minor: number | null;
  is_active: boolean;
  is_out_of_stock: boolean;
  deleted_at: Date | null;
};

type ComboRow = {
  id: string;
  product_id: string;
  name: string;
  active: boolean;
  version: number;
};

type SizeRow = {
  id: string;
  combo_id: string;
  name: string;
  price_delta_minor: number;
  is_default: boolean;
  sort_order: number;
  active: boolean;
};

type ComponentRow = {
  size_id: string;
  product_id: string;
  quantity: number | string;
  product_name: string;
  unit: string | null;
  cost_mode: string | null;
  manual_cost_minor: number | null;
  product_active: boolean;
  product_out_of_stock: boolean;
  sort_order: number;
};

type AddonRow = {
  id: string;
  combo_id: string;
  product_id: string;
  name: string;
  component_quantity: number | string;
  price_minor: number;
  max_quantity: number;
  sort_order: number;
  active: boolean;
  product_name: string;
  unit: string | null;
  cost_mode: string | null;
  manual_cost_minor: number | null;
  product_active: boolean;
  product_out_of_stock: boolean;
};

type RecipeRow = {
  product_id: string;
  ingredient_id: string;
  quantity: number;
  ingredient_name: string;
  ingredient_cost_mode: string | null;
};

type MenuStockRow = {
  product_id: string;
  available: bigint;
  paused_indefinitely: boolean;
  paused_until: Date | null;
};

function normalizedUnit(value: string | null): 'piece' | 'kg' | 'liter' {
  if (value === 'kg' || value === 'liter') return value;
  return 'piece';
}

function normalizedCostMode(
  value: string | null,
): ComboStockPart['costMode'] {
  if (
    value === 'automatic' ||
    value === 'recipe' ||
    value === 'manual'
  )
    return value;
  return 'unspecified';
}

function asSafeInteger(value: number | bigint | string, label: string) {
  const result = Number(value);
  if (!Number.isSafeInteger(result))
    throw new ConflictException(`${label} exceeds safe integer precision`);
  return result;
}

function baseQuantity(quantity: number | string, unit: string | null) {
  const value = Number(quantity);
  if (!Number.isFinite(value) || value <= 0)
    throw new ConflictException('Combo component quantity is invalid');
  const unitSize = normalizedUnit(unit) === 'piece' ? 1 : 1000;
  const base = value * unitSize;
  const rounded = Math.round(base);
  if (
    !Number.isSafeInteger(rounded) ||
    rounded < 1 ||
    Math.abs(base - rounded) > 0.000001
  )
    throw new ConflictException(
      'Combo quantities must resolve to whole pieces, grams or millilitres',
    );
  return rounded;
}

function comboSelectionValue(value: unknown): ComboSelection | undefined {
  if (value === undefined || value === null) return undefined;
  if (!value || typeof value !== 'object')
    throw new BadRequestException('Invalid combo selection');
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.sizeId !== 'string')
    throw new BadRequestException('Choose a combo size');
  const addOns = candidate.addOns;
  if (addOns !== undefined && !Array.isArray(addOns))
    throw new BadRequestException('Invalid combo add-ons');
  return {
    sizeId: candidate.sizeId,
    addOns: (addOns as Array<Record<string, unknown>> | undefined)?.map(
      (item) => ({
        optionId: String(item?.optionId ?? ''),
        quantity: Number(item?.quantity),
      }),
    ),
  };
}

@Injectable()
export class ComboResolver {
  constructor(private readonly database: PrismaClient) {}

  async getConfiguration(shopId: string, productId: string) {
    const product = await this.database.products.findFirst({
      where: { id: productId, shopId, deletedAt: null },
      select: { id: true },
    });
    if (!product) throw new NotFoundException('Product not found');
    return this.database.$transaction(async (tx) => {
      const [combo] = await tx.$queryRaw<ComboRow[]>`
        SELECT id,product_id,name,active,version FROM product_combos
        WHERE shop_id=${shopId}::uuid AND product_id=${productId}::uuid`;
      if (!combo) return { productId, combo: null };
      const sizes = await tx.$queryRaw<SizeRow[]>`
        SELECT id,combo_id,name,price_delta_minor,is_default,sort_order,active
        FROM product_combo_sizes WHERE shop_id=${shopId}::uuid AND combo_id=${combo.id}::uuid
        ORDER BY sort_order,id`;
      const components = await tx.$queryRaw<ComponentRow[]>`
        SELECT c.size_id,c.component_product_id AS product_id,c.quantity::text,
          p.name AS product_name,i.unit,i.cost_mode,i.manual_cost_minor,
          p.is_active AS product_active,p.is_out_of_stock AS product_out_of_stock,c.sort_order
        FROM product_combo_components c
        JOIN products p ON p.id=c.component_product_id AND p.shop_id=c.shop_id
        LEFT JOIN inventory_items i ON i.shop_id=c.shop_id AND i.product_id=c.component_product_id
        WHERE c.shop_id=${shopId}::uuid AND c.combo_id=${combo.id}::uuid
        ORDER BY c.size_id,c.sort_order,c.id`;
      const addOns = await tx.$queryRaw<AddonRow[]>`
        SELECT a.id,a.combo_id,a.component_product_id AS product_id,a.name,a.component_quantity::text,
          a.price_minor,a.max_quantity,a.sort_order,a.active,p.name AS product_name,
          i.unit,i.cost_mode,i.manual_cost_minor,p.is_active AS product_active,
          p.is_out_of_stock AS product_out_of_stock
        FROM product_combo_addons a
        JOIN products p ON p.id=a.component_product_id AND p.shop_id=a.shop_id
        LEFT JOIN inventory_items i ON i.shop_id=a.shop_id AND i.product_id=a.component_product_id
        WHERE a.shop_id=${shopId}::uuid AND a.combo_id=${combo.id}::uuid
        ORDER BY a.sort_order,a.id`;
      return {
        productId,
        name: combo.name,
        active: combo.active,
        version: combo.version,
        sizes: sizes.map((size) => ({
          id: size.id,
          name: size.name,
          priceDeltaMinor: size.price_delta_minor,
          default: size.is_default,
          active: size.active,
          components: components
            .filter((item) => item.size_id === size.id)
            .map((item) => ({
              productId: item.product_id,
              productName: item.product_name,
              quantity: Number(item.quantity),
              unit: normalizedUnit(item.unit),
              active: item.product_active && !item.product_out_of_stock,
            })),
        })),
        addOns: addOns.map((item) => ({
          id: item.id,
          productId: item.product_id,
          productName: item.product_name,
          name: item.name,
          quantity: Number(item.component_quantity),
          priceMinor: item.price_minor,
          maxQuantity: item.max_quantity,
          active: item.active,
          productAvailable: item.product_active && !item.product_out_of_stock,
        })),
      };
    });
  }

  async replaceConfiguration(
    shopId: string,
    productId: string,
    input: ProductComboDto,
  ) {
    const sizes = input.sizes;
    const addOns = input.addOns ?? [];
    this.validateDefinition(input.name, sizes, addOns);
    return this.database.$transaction(
      async (tx) => {
        const products = await tx.$queryRaw<ProductRow[]>`
          SELECT p.id,p.name,p.price_minor,i.pos_price_minor,i.unit,i.cost_mode,i.manual_cost_minor,
            p.is_active,p.is_out_of_stock,p.deleted_at
          FROM products p LEFT JOIN inventory_items i ON i.shop_id=p.shop_id AND i.product_id=p.id
          WHERE p.shop_id=${shopId}::uuid AND p.id=${productId}::uuid AND p.deleted_at IS NULL
          FOR UPDATE OF p`;
        if (!products[0]) throw new NotFoundException('Product not found');
        if (products[0].cost_mode === 'recipe')
          throw new BadRequestException('A recipe product cannot also be a combo');
        const productIds = [
          ...new Set([
            ...sizes.flatMap((size) => size.components.map((part) => part.productId)),
            ...addOns.map((addon) => addon.productId),
          ]),
        ];
        if (productIds.includes(productId))
          throw new BadRequestException('A combo cannot contain itself');
        const children = productIds.length
          ? await tx.$queryRaw<ProductRow[]>`
              SELECT p.id,p.name,p.price_minor,i.pos_price_minor,i.unit,i.cost_mode,i.manual_cost_minor,
                p.is_active,p.is_out_of_stock,p.deleted_at
              FROM products p LEFT JOIN inventory_items i ON i.shop_id=p.shop_id AND i.product_id=p.id
              WHERE p.shop_id=${shopId}::uuid AND p.id=ANY(${productIds}::uuid[])
                AND p.deleted_at IS NULL AND p.is_active
            `
          : [];
        const childById = new Map(children.map((child) => [child.id, child]));
        if (childById.size !== productIds.length)
          throw new BadRequestException(
            'Combo components and add-ons must be active products in this shop',
          );
        const nestedCombos = productIds.length
          ? await tx.$queryRaw<Array<{ product_id: string }>>`
              SELECT product_id FROM product_combos
              WHERE shop_id=${shopId}::uuid AND product_id=ANY(${productIds}::uuid[])
            `
          : [];
        if (nestedCombos.length)
          throw new BadRequestException('Nested combos are not supported');
        const recipeProductIds = productIds.filter(
          (id) => childById.get(id)?.cost_mode === 'recipe',
        );
        if (recipeProductIds.length) {
          const recipeRows = await tx.$queryRaw<Array<{ product_id: string; ingredient_cost_mode: string | null }>>`
            SELECT r.product_id,i.cost_mode AS ingredient_cost_mode FROM inventory_recipes r
            JOIN inventory_items i ON i.shop_id=r.shop_id AND i.product_id=r.ingredient_id
            WHERE r.shop_id=${shopId}::uuid AND r.product_id=ANY(${recipeProductIds}::uuid[])
          `;
          if (
            recipeRows.some((row) => row.ingredient_cost_mode === 'recipe') ||
            recipeProductIds.some(
              (id) => !recipeRows.some((row) => row.product_id === id),
            )
          )
            throw new BadRequestException('Nested recipes are not supported');
        }
        const ids = [
          ...sizes.map((size) => size.id),
          ...addOns.map((addon) => addon.id),
        ];
        const collisions = ids.length
          ? await tx.$queryRaw<Array<{ id: string }>>`
              SELECT id FROM product_combo_sizes
              WHERE id=ANY(${ids}::uuid[])
              UNION ALL
              SELECT id FROM product_combo_addons
              WHERE id=ANY(${ids}::uuid[])
            `
          : [];
        const [existing] = await tx.$queryRaw<ComboRow[]>`
          SELECT id,product_id,name,active,version FROM product_combos
          WHERE shop_id=${shopId}::uuid AND product_id=${productId}::uuid FOR UPDATE`;
        if (collisions.some((collision) =>
          sizes.some((size) => size.id === collision.id) ||
          addOns.some((addon) => addon.id === collision.id)
        )) {
          const owned = new Set<string>();
          if (existing) {
            const [ownedSizes, ownedAddons] = await Promise.all([
              tx.$queryRaw<Array<{ id: string }>>`
                SELECT id FROM product_combo_sizes
                WHERE shop_id=${shopId}::uuid AND combo_id=${existing.id}::uuid`,
              tx.$queryRaw<Array<{ id: string }>>`
                SELECT id FROM product_combo_addons
                WHERE shop_id=${shopId}::uuid AND combo_id=${existing.id}::uuid`,
            ]);
            for (const row of [...ownedSizes, ...ownedAddons]) owned.add(row.id);
          }
          if (collisions.some((collision) => !owned.has(collision.id)))
            throw new ConflictException(
              'A combo size or add-on ID is already used by another combo',
            );
        }
        let comboId: string;
        let version: number;
        if (existing) {
          comboId = existing.id;
          version = existing.version + 1;
          await tx.$executeRaw`
            UPDATE product_combos SET name=${input.name.trim()},active=${input.active},
              version=version+1,updated_at=now()
            WHERE shop_id=${shopId}::uuid AND id=${comboId}::uuid`;
          await tx.$executeRaw`
            DELETE FROM product_combo_sizes WHERE shop_id=${shopId}::uuid AND combo_id=${comboId}::uuid`;
          await tx.$executeRaw`
            DELETE FROM product_combo_addons WHERE shop_id=${shopId}::uuid AND combo_id=${comboId}::uuid`;
        } else {
          comboId = randomUUID();
          version = 1;
          await tx.$executeRaw`
            INSERT INTO product_combos(id,shop_id,product_id,name,active,version)
            VALUES(${comboId}::uuid,${shopId}::uuid,${productId}::uuid,${input.name.trim()},${input.active},${version})`;
        }
        for (const [sizeOrder, size] of sizes.entries()) {
          await tx.$executeRaw`
            INSERT INTO product_combo_sizes(id,shop_id,combo_id,name,price_delta_minor,is_default,sort_order,active)
            VALUES(${size.id}::uuid,${shopId}::uuid,${comboId}::uuid,${size.name.trim()},
              ${size.priceDeltaMinor},${size.default},${size.sortOrder ?? sizeOrder},${size.active ?? true})`;
          for (const [componentOrder, component] of size.components.entries()) {
            const child = childById.get(component.productId)!;
            baseQuantity(component.quantity, child.unit);
            await tx.$executeRaw`
              INSERT INTO product_combo_components(shop_id,combo_id,size_id,component_product_id,quantity,sort_order)
              VALUES(${shopId}::uuid,${comboId}::uuid,${size.id}::uuid,${component.productId}::uuid,
                ${component.quantity},${component.sortOrder ?? componentOrder})`;
          }
        }
        for (const [addonOrder, addon] of addOns.entries()) {
          const child = childById.get(addon.productId)!;
          baseQuantity(addon.quantity, child.unit);
          await tx.$executeRaw`
            INSERT INTO product_combo_addons(id,shop_id,combo_id,component_product_id,name,component_quantity,
              price_minor,max_quantity,sort_order,active)
            VALUES(${addon.id}::uuid,${shopId}::uuid,${comboId}::uuid,${addon.productId}::uuid,
              ${addon.name.trim()},${addon.quantity},${addon.priceMinor},${addon.maxQuantity},
              ${addon.sortOrder ?? addonOrder},${addon.active ?? true})`;
        }
        return { productId, name: input.name.trim(), active: input.active, version };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    ).then(async () => this.getConfiguration(shopId, productId));
  }

  async resolveLines(
    tx: Prisma.TransactionClient,
    shopId: string,
    inputs: ComboResolvedLineInput[],
    channel: ComboPriceChannel,
  ): Promise<ComboResolvedLine[]> {
    if (!inputs.length) return [];
    if (new Set(inputs.map((line) => line.sourceLineId)).size !== inputs.length)
      throw new BadRequestException('Each cart line requires a unique source line ID');
    const productIds = [...new Set(inputs.map((line) => line.productId))];
    const productRows = await tx.$queryRaw<ProductRow[]>`
      SELECT p.id,p.name,p.price_minor,i.pos_price_minor,i.unit,i.cost_mode,i.manual_cost_minor,
        p.is_active,p.is_out_of_stock,p.deleted_at
      FROM products p LEFT JOIN inventory_items i ON i.shop_id=p.shop_id AND i.product_id=p.id
      WHERE p.shop_id=${shopId}::uuid AND p.id=ANY(${productIds}::uuid[])
        AND p.deleted_at IS NULL AND p.is_active`;
    const byProduct = new Map(productRows.map((product) => [product.id, product]));
    if (byProduct.size !== productIds.length)
      throw new ConflictException('One or more products are no longer available');
    const comboRows = await tx.$queryRaw<ComboRow[]>`
      SELECT id,product_id,name,active,version FROM product_combos
      WHERE shop_id=${shopId}::uuid AND product_id=ANY(${productIds}::uuid[])
      ORDER BY product_id FOR SHARE`;
    const comboByProduct = new Map(comboRows.map((combo) => [combo.product_id, combo]));
    const activeSelections = inputs.filter((line) =>
      comboByProduct.get(line.productId)?.active,
    );
    for (const line of activeSelections) {
      const selection = comboSelectionValue(line.combo);
      if (!selection || !isUUID(selection.sizeId))
        throw new BadRequestException('Choose a valid combo size');
      if (
        selection.addOns?.some(
          (addon) => !isUUID(addon.optionId) || !Number.isSafeInteger(addon.quantity),
        )
      )
        throw new BadRequestException('Choose valid combo add-ons');
      if (
        new Set(selection.addOns?.map((addon) => addon.optionId) ?? []).size !==
        (selection.addOns?.length ?? 0)
      )
        throw new BadRequestException('Choose each combo add-on once and set its quantity');
    }
    const selectedSizes = activeSelections.map(
      (line) => comboSelectionValue(line.combo)!.sizeId,
    );
    const selectedAddonIds = activeSelections.flatMap((line) =>
      (comboSelectionValue(line.combo)?.addOns ?? []).map((addon) => addon.optionId),
    );
    const sizeRows = selectedSizes.length
      ? await tx.$queryRaw<SizeRow[]>`
          SELECT s.id,s.combo_id,s.name,s.price_delta_minor,s.is_default,s.sort_order,s.active
          FROM product_combo_sizes s
          WHERE s.shop_id=${shopId}::uuid AND s.id=ANY(${selectedSizes}::uuid[]) AND s.active
          FOR SHARE
        `
      : [];
    const sizeById = new Map(sizeRows.map((size) => [size.id, size]));
    const components = sizeRows.length
      ? await tx.$queryRaw<ComponentRow[]>`
          SELECT c.size_id,c.component_product_id AS product_id,c.quantity::text,
            p.name AS product_name,i.unit,i.cost_mode,i.manual_cost_minor,
            p.is_active AS product_active,p.is_out_of_stock AS product_out_of_stock,c.sort_order
          FROM product_combo_components c
          JOIN products p ON p.id=c.component_product_id AND p.shop_id=c.shop_id
          LEFT JOIN inventory_items i ON i.shop_id=c.shop_id AND i.product_id=c.component_product_id
          WHERE c.shop_id=${shopId}::uuid AND c.size_id=ANY(${selectedSizes}::uuid[])
          ORDER BY c.size_id,c.sort_order,c.id
        `
      : [];
    const addOnRows = selectedAddonIds.length
      ? await tx.$queryRaw<AddonRow[]>`
          SELECT a.id,a.combo_id,a.component_product_id AS product_id,a.name,a.component_quantity::text,
            a.price_minor,a.max_quantity,a.sort_order,a.active,p.name AS product_name,
            i.unit,i.cost_mode,i.manual_cost_minor,p.is_active AS product_active,
            p.is_out_of_stock AS product_out_of_stock
          FROM product_combo_addons a
          JOIN products p ON p.id=a.component_product_id AND p.shop_id=a.shop_id
          LEFT JOIN inventory_items i ON i.shop_id=a.shop_id AND i.product_id=a.component_product_id
          WHERE a.shop_id=${shopId}::uuid AND a.id=ANY(${selectedAddonIds}::uuid[]) AND a.active
          ORDER BY a.sort_order,a.id
        `
      : [];
    const addOnById = new Map(addOnRows.map((addon) => [addon.id, addon]));
    for (const line of inputs) {
      const combo = comboByProduct.get(line.productId);
      if (combo?.active && !line.combo)
        throw new BadRequestException(`Choose a size for ${combo.name}`);
      if ((!combo || !combo.active) && line.combo)
        throw new ConflictException('This product no longer has an active combo configuration');
      if (!combo?.active) continue;
      const selection = comboSelectionValue(line.combo)!;
      const size = sizeById.get(selection.sizeId);
      if (!size || size.combo_id !== combo.id)
        throw new ConflictException('The selected combo size is unavailable');
      if (!Number.isSafeInteger(line.quantity) || line.quantity < 1)
        throw new BadRequestException('Combo quantity must be a whole positive number');
      for (const addonSelection of selection.addOns ?? []) {
        const addon = addOnById.get(addonSelection.optionId);
        if (!addon || addon.combo_id !== combo.id)
          throw new ConflictException('The selected combo add-on is unavailable');
        if (
          !Number.isSafeInteger(addonSelection.quantity) ||
          addonSelection.quantity < 1 ||
          addonSelection.quantity > addon.max_quantity
        )
          throw new BadRequestException(
            `${addon.name} quantity must be between 1 and ${addon.max_quantity}`,
          );
      }
    }
    const selectedComponentRows = components.filter((component) =>
      sizeRows.some((size) => size.id === component.size_id),
    );
    const chosenAddOns = addOnRows.filter((addon) => selectedAddonIds.includes(addon.id));
    const selectedChildIds = [
      ...new Set([
        ...selectedComponentRows.map((component) => component.product_id),
        ...chosenAddOns.map((addon) => addon.product_id),
      ]),
    ];
    const childProducts = selectedChildIds.length
      ? await tx.$queryRaw<ProductRow[]>`
          SELECT p.id,p.name,p.price_minor,i.pos_price_minor,i.unit,i.cost_mode,i.manual_cost_minor,
            p.is_active,p.is_out_of_stock,p.deleted_at
          FROM products p LEFT JOIN inventory_items i ON i.shop_id=p.shop_id AND i.product_id=p.id
          WHERE p.shop_id=${shopId}::uuid AND p.id=ANY(${selectedChildIds}::uuid[])
            AND p.deleted_at IS NULL AND p.is_active
        `
      : [];
    for (const child of childProducts) byProduct.set(child.id, child);
    if (childProducts.length !== selectedChildIds.length)
      throw new ConflictException('A combo component is no longer available');
    if (
      selectedComponentRows.some((component) => !component.product_active) ||
      chosenAddOns.some((addon) => !addon.product_active)
    )
      throw new ConflictException('A combo component is no longer active');
    const recipeProductIds = [
      ...new Set([
        ...inputs
          .filter((line) => !comboByProduct.get(line.productId)?.active)
          .map((line) => line.productId)
          .filter((id) => byProduct.get(id)?.cost_mode === 'recipe'),
        ...selectedChildIds.filter(
          (id) => normalizedCostMode(byProduct.get(id)?.cost_mode ?? null) === 'recipe',
        ),
      ]),
    ];
    const recipeRows = recipeProductIds.length
      ? await tx.$queryRaw<RecipeRow[]>`
          SELECT r.product_id,r.ingredient_id,r.quantity,p.name AS ingredient_name,i.cost_mode AS ingredient_cost_mode
          FROM inventory_recipes r
          JOIN products p ON p.shop_id=r.shop_id AND p.id=r.ingredient_id
          LEFT JOIN inventory_items i ON i.shop_id=r.shop_id AND i.product_id=r.ingredient_id
          WHERE r.shop_id=${shopId}::uuid AND r.product_id=ANY(${recipeProductIds}::uuid[])
          ORDER BY r.product_id,r.ingredient_id
        `
      : [];
    const recipesByProduct = new Map<string, ComboRecipePart[]>();
    for (const row of recipeRows) {
      if (row.ingredient_cost_mode === 'recipe')
        throw new ConflictException('Nested recipes are not supported');
      const parts = recipesByProduct.get(row.product_id) ?? [];
      parts.push({
        itemId: row.ingredient_id,
        productName: row.ingredient_name,
        quantity: row.quantity,
      });
      recipesByProduct.set(row.product_id, parts);
    }
    for (const recipeProductId of recipeProductIds)
      if (!recipesByProduct.get(recipeProductId)?.length)
        throw new ConflictException('A recipe component has no ingredients');
    const ingredientIds = [...new Set(recipeRows.map((row) => row.ingredient_id))];
    if (ingredientIds.length) {
      const ingredientCombos = await tx.$queryRaw<Array<{ product_id: string }>>`
        SELECT product_id FROM product_combos
        WHERE shop_id=${shopId}::uuid AND product_id=ANY(${ingredientIds}::uuid[])
      `;
      if (ingredientCombos.length)
        throw new ConflictException('Nested combos are not supported');
    }
    const componentRowsBySize = new Map<string, ComponentRow[]>();
    for (const component of selectedComponentRows) {
      const rows = componentRowsBySize.get(component.size_id) ?? [];
      rows.push(component);
      componentRowsBySize.set(component.size_id, rows);
    }
    const addOnSelectionsByLine = new Map<string, Map<string, number>>();
    for (const line of activeSelections) {
      const selections = comboSelectionValue(line.combo)?.addOns ?? [];
      addOnSelectionsByLine.set(
        line.sourceLineId,
        new Map(selections.map((item) => [item.optionId, item.quantity])),
      );
    }
    return inputs.map((line) => {
      const product = byProduct.get(line.productId)!;
      const combo = comboByProduct.get(line.productId);
      const selection = combo?.active ? comboSelectionValue(line.combo)! : undefined;
      const priceBase =
        channel === 'online'
          ? product.price_minor
          : (product.pos_price_minor ?? product.price_minor);
      if (!combo?.active || !selection) {
        return {
          sourceLineId: line.sourceLineId,
          productId: product.id,
          productName: product.name,
          quantity: line.quantity,
          unitPriceMinor: priceBase,
          comboSnapshot: null,
          stockParts: [this.productStockPart(product, 1, recipesByProduct)],
        };
      }
      if (normalizedUnit(product.unit) !== 'piece')
        throw new BadRequestException('Combo products must use piece quantities');
      const size = sizeById.get(selection.sizeId)!;
      const addOnQuantities = addOnSelectionsByLine.get(line.sourceLineId) ?? new Map();
      const chosen = [...addOnQuantities.entries()].map(([id, quantity]) => ({
        addon: addOnById.get(id)!,
        quantity,
      }));
      const addOnMinor = chosen.reduce(
        (sum, item) => sum + item.addon.price_minor * item.quantity,
        0,
      );
      const unitPriceMinor = priceBase + size.price_delta_minor + addOnMinor;
      if (
        !Number.isSafeInteger(unitPriceMinor) ||
        unitPriceMinor < 0 ||
        unitPriceMinor > 10000000
      )
        throw new ConflictException('Combo selection has an invalid price');
      const componentSnapshots: ComboSnapshot['components'] = [];
      const stockPartsById = new Map<string, ComboStockPart>();
      const addStockPart = (
        row: ComponentRow | AddonRow,
        quantity: number | string,
        source: 'fixed' | 'add_on',
        optionId?: string,
      ) => {
        const unitsPerSelectedParent = baseQuantity(quantity, row.unit);
        componentSnapshots.push({
          productId: row.product_id,
          productName: row.product_name,
          quantity: Number(quantity),
          baseQuantity: unitsPerSelectedParent,
          unit: normalizedUnit(row.unit),
          source,
          ...(optionId ? { optionId } : {}),
        });
        const prior = stockPartsById.get(row.product_id);
        if (prior) {
          prior.unitsPerParent += unitsPerSelectedParent;
          return;
        }
        const child = byProduct.get(row.product_id);
        if (!child)
          throw new ConflictException('A combo component is no longer available');
        stockPartsById.set(
          row.product_id,
          this.productStockPart(child, unitsPerSelectedParent, recipesByProduct),
        );
      };
      for (const component of componentRowsBySize.get(size.id) ?? [])
        addStockPart(component, component.quantity, 'fixed');
      for (const selected of chosen)
        addStockPart(
          selected.addon,
          Number(selected.addon.component_quantity) * selected.quantity,
          'add_on',
          selected.addon.id,
        );
      const snapshot: ComboSnapshot = {
        productId: product.id,
        comboName: combo.name,
        catalogVersion: combo.version,
        sizeId: size.id,
        sizeName: size.name,
        sizePriceDeltaMinor: size.price_delta_minor,
        lineQuantity: line.quantity,
        unitPriceMinor,
        addOns: chosen.map(({ addon, quantity }) => ({
          optionId: addon.id,
          name: addon.name,
          productId: addon.product_id,
          productName: addon.product_name,
          quantity,
          unitPriceMinor: addon.price_minor,
          componentQuantity: Number(addon.component_quantity),
          componentBaseQuantity: baseQuantity(addon.component_quantity, addon.unit) * quantity,
        })),
        components: componentSnapshots,
        stockParts: [...stockPartsById.values()],
      };
      return {
        sourceLineId: line.sourceLineId,
        productId: product.id,
        productName: product.name,
        quantity: line.quantity,
        unitPriceMinor,
        comboSnapshot: snapshot,
        stockParts: snapshot.stockParts,
      };
    });
  }

  publicCatalog(shopId: string, productIds: string[]) {
    return this.database.$transaction((tx) =>
      this.catalogForMenu(tx, shopId, productIds),
    );
  }

  async catalogForMenu(
    tx: Prisma.TransactionClient,
    shopId: string,
    productIds: string[],
  ) {
    if (!productIds.length) return new Map<string, Record<string, unknown>>();
    const combos = await tx.$queryRaw<ComboRow[]>`
      SELECT id,product_id,name,active,version FROM product_combos
      WHERE shop_id=${shopId}::uuid AND product_id=ANY(${productIds}::uuid[]) AND active
      ORDER BY product_id`;
    if (!combos.length) return new Map<string, Record<string, unknown>>();
    const comboIds = combos.map((combo) => combo.id);
    const sizes = await tx.$queryRaw<SizeRow[]>`
      SELECT id,combo_id,name,price_delta_minor,is_default,sort_order,active
      FROM product_combo_sizes WHERE shop_id=${shopId}::uuid AND combo_id=ANY(${comboIds}::uuid[]) AND active
      ORDER BY combo_id,sort_order,id`;
    const sizeIds = sizes.map((size) => size.id);
    const components = sizeIds.length
      ? await tx.$queryRaw<ComponentRow[]>`
          SELECT c.size_id,c.component_product_id AS product_id,c.quantity::text,
            p.name AS product_name,i.unit,i.cost_mode,i.manual_cost_minor,
            p.is_active AS product_active,p.is_out_of_stock AS product_out_of_stock,c.sort_order
          FROM product_combo_components c JOIN products p
            ON p.id=c.component_product_id AND p.shop_id=c.shop_id
          LEFT JOIN inventory_items i ON i.shop_id=c.shop_id AND i.product_id=c.component_product_id
          WHERE c.shop_id=${shopId}::uuid AND c.size_id=ANY(${sizeIds}::uuid[])
          ORDER BY c.size_id,c.sort_order,c.id
        `
      : [];
    const addOns = await tx.$queryRaw<AddonRow[]>`
      SELECT a.id,a.combo_id,a.component_product_id AS product_id,a.name,a.component_quantity::text,
        a.price_minor,a.max_quantity,a.sort_order,a.active,p.name AS product_name,
        i.unit,i.cost_mode,i.manual_cost_minor,p.is_active AS product_active,
        p.is_out_of_stock AS product_out_of_stock
      FROM product_combo_addons a JOIN products p
        ON p.id=a.component_product_id AND p.shop_id=a.shop_id
      LEFT JOIN inventory_items i ON i.shop_id=a.shop_id AND i.product_id=a.component_product_id
      WHERE a.shop_id=${shopId}::uuid AND a.combo_id=ANY(${comboIds}::uuid[]) AND a.active
      ORDER BY a.combo_id,a.sort_order,a.id
    `;
    const childIds = [
      ...new Set([
        ...components.map((component) => component.product_id),
        ...addOns.map((addon) => addon.product_id),
      ]),
    ];
    const childProducts = childIds.length
      ? await tx.$queryRaw<ProductRow[]>`
          SELECT p.id,p.name,p.price_minor,i.pos_price_minor,i.unit,i.cost_mode,i.manual_cost_minor,
            p.is_active,p.is_out_of_stock,p.deleted_at
          FROM products p LEFT JOIN inventory_items i ON i.shop_id=p.shop_id AND i.product_id=p.id
          WHERE p.shop_id=${shopId}::uuid AND p.id=ANY(${childIds}::uuid[]) AND p.deleted_at IS NULL
        `
      : [];
    const childById = new Map(childProducts.map((product) => [product.id, product]));
    const recipeIds = childProducts
      .filter((product) => product.cost_mode === 'recipe')
      .map((product) => product.id);
    const recipes = recipeIds.length
      ? await tx.$queryRaw<RecipeRow[]>`
          SELECT r.product_id,r.ingredient_id,r.quantity,p.name AS ingredient_name,i.cost_mode AS ingredient_cost_mode
          FROM inventory_recipes r JOIN products p ON p.shop_id=r.shop_id AND p.id=r.ingredient_id
          LEFT JOIN inventory_items i ON i.shop_id=r.shop_id AND i.product_id=r.ingredient_id
          WHERE r.shop_id=${shopId}::uuid AND r.product_id=ANY(${recipeIds}::uuid[])
        `
      : [];
    const recipesByProduct = new Map<string, ComboRecipePart[]>();
    for (const recipe of recipes) {
      const rows = recipesByProduct.get(recipe.product_id) ?? [];
      rows.push({ itemId: recipe.ingredient_id, productName: recipe.ingredient_name, quantity: recipe.quantity });
      recipesByProduct.set(recipe.product_id, rows);
    }
    const stockIds = [
      ...new Set([
        ...childProducts.filter((product) => product.cost_mode === 'automatic').map((product) => product.id),
        ...recipes.map((recipe) => recipe.ingredient_id),
      ]),
    ];
    const stockRows = stockIds.length
      ? await tx.$queryRaw<MenuStockRow[]>`
          SELECT product_id,greatest(on_hand-reserved-pending_return,0) AS available,
            paused_indefinitely,paused_until
          FROM inventory_items WHERE shop_id=${shopId}::uuid AND product_id=ANY(${stockIds}::uuid[])
        `
      : [];
    const stockById = new Map(stockRows.map((row) => [row.product_id, row]));
    const recipesByChild = new Map(recipesByProduct);
    const demandFor = (rows: Array<{ productId: string; quantity: number | string }>) => {
      const demand = new Map<string, number>();
      let available = true;
      for (const row of rows) {
        const product = childById.get(row.productId);
        if (!product || !product.is_active || product.is_out_of_stock) {
          available = false;
          continue;
        }
        const units = baseQuantity(row.quantity, product.unit);
        const costMode = normalizedCostMode(product.cost_mode);
        const parts =
          costMode === 'recipe' ? recipesByChild.get(product.id) ?? [] : [];
        if (costMode === 'recipe' && !parts.length) {
          available = false;
          continue;
        }
        const demands =
          costMode === 'automatic'
            ? [[product.id, units] as const]
            : costMode === 'recipe'
              ? parts.map((part) => [part.itemId, part.quantity * units] as const)
              : [];
        for (const [stockId, quantity] of demands)
          demand.set(stockId, (demand.get(stockId) ?? 0) + quantity);
      }
      for (const [stockId, quantity] of demand) {
        const stock = stockById.get(stockId);
        if (
          !stock ||
          stock.paused_indefinitely ||
          (stock.paused_until && stock.paused_until > new Date()) ||
          Number(stock.available) < quantity
        )
          available = false;
      }
      return available;
    };
    const result = new Map<string, Record<string, unknown>>();
    for (const combo of combos) {
      const comboSizes = sizes.filter((size) => size.combo_id === combo.id);
      const publicSizes = comboSizes.map((size) => {
        const fixed = components.filter((component) => component.size_id === size.id);
        return {
          id: size.id,
          name: size.name,
          priceDeltaMinor: size.price_delta_minor,
          default: size.is_default,
          available: fixed.length > 0 && demandFor(fixed.map((component) => ({
            productId: component.product_id,
            quantity: component.quantity,
          }))),
        };
      });
      const publicAddOns = addOns
        .filter((addon) => addon.combo_id === combo.id)
        .map((addon) => ({
          id: addon.id,
          name: addon.name,
          priceMinor: addon.price_minor,
          maxQuantity: addon.max_quantity,
          available: demandFor([{ productId: addon.product_id, quantity: addon.component_quantity }]),
        }));
      result.set(combo.product_id, {
        name: combo.name,
        version: combo.version,
        available: publicSizes.some((size) => size.available),
        sizes: publicSizes,
        addOns: publicAddOns,
      });
    }
    return result;
  }

  private productStockPart(
    product: ProductRow,
    unitsPerParent: number,
    recipesByProduct: Map<string, ComboRecipePart[]>,
  ): ComboStockPart {
    const costMode = normalizedCostMode(product.cost_mode);
    const unit = normalizedUnit(product.unit);
    return {
      productId: product.id,
      productName: product.name,
      unit,
      unitSize: unit === 'piece' ? 1 : 1000,
      costMode,
      manualCostMinor:
        product.manual_cost_minor === null
          ? null
          : Number(product.manual_cost_minor),
      unitsPerParent,
      recipe: recipesByProduct.get(product.id) ?? [],
    };
  }

  private validateDefinition(
    name: string,
    sizes: ProductComboDto['sizes'],
    addOns: NonNullable<ProductComboDto['addOns']>,
  ) {
    if (!name.trim()) throw new BadRequestException('Combo name is required');
    if (sizes.filter((size) => size.active !== false && size.default).length !== 1)
      throw new BadRequestException('An active combo must have exactly one active default size');
    const sizeIds = sizes.map((size) => size.id);
    if (new Set(sizeIds).size !== sizeIds.length)
      throw new BadRequestException('Combo size IDs must be unique');
    const sizeNames = sizes.map((size) => size.name.trim().toLocaleLowerCase());
    if (new Set(sizeNames).size !== sizeNames.length)
      throw new BadRequestException('Combo size names must be unique');
    for (const size of sizes) {
      if (!size.name.trim() || !size.components.length)
        throw new BadRequestException('Each combo size needs a name and components');
      const productIds = size.components.map((component) => component.productId);
      if (new Set(productIds).size !== productIds.length)
        throw new BadRequestException('A product can appear once in each combo size');
    }
    const addonIds = addOns.map((addon) => addon.id);
    if (new Set(addonIds).size !== addonIds.length)
      throw new BadRequestException('Combo add-on IDs must be unique');
    if (sizeIds.some((id) => addonIds.includes(id)))
      throw new BadRequestException('Size and add-on IDs must be distinct');
    const addonNames = addOns.map((addon) => addon.name.trim().toLocaleLowerCase());
    if (new Set(addonNames).size !== addonNames.length)
      throw new BadRequestException('Combo add-on names must be unique');
    for (const addon of addOns)
      if (!addon.name.trim()) throw new BadRequestException('Combo add-on name is required');
  }
}

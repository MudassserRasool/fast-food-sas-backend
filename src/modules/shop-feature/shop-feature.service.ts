import { RealtimeService } from '../../core/realtime/realtime.service';
import {
  policyKeys,
  type OperatingPolicyDto,
} from './dto/operating-policy.dto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Optional,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { isUUID } from 'class-validator';
import {
  LEGACY_SHOP_FEATURE_DEFAULTS,
  SHOP_FEATURE_KEYS,
  type ShopFeature,
  type ShopFeatureMap,
} from './shop-feature.constants';
import type { ShopModelDto } from './dto/shop-model.dto';

type OverrideSource =
  'shop_override' | 'business_model' | 'legacy_default' | 'off';
type ShopModelRecord = {
  id: string;
  key: string;
  name: string;
  description: string | null;
  features: Prisma.JsonValue;
  createdAt: Date;
  updatedAt: Date;
};

@Injectable()
export class ShopFeatureService {
  constructor(
    private readonly database: PrismaClient,
    @Optional() private readonly realtime?: RealtimeService,
  ) {}

  private notifyShop(shopId: string) {
    this.realtime?.publish('shop.features_changed', { shopId, toneId: null });
  }

  private hasFeature(feature: string): feature is ShopFeature {
    return SHOP_FEATURE_KEYS.some((key) => key === feature);
  }

  private featureMap(input: unknown, fillMissing = true): ShopFeatureMap {
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw new BadRequestException('Features must be an object of booleans');
    const source = input as Record<string, unknown>;
    for (const [key, enabled] of Object.entries(source)) {
      if (!this.hasFeature(key))
        throw new BadRequestException(`Unknown shop feature: ${key}`);
      if (typeof enabled !== 'boolean')
        throw new BadRequestException(`Feature ${key} must be a boolean`);
    }
    const result = {} as ShopFeatureMap;
    for (const key of SHOP_FEATURE_KEYS) {
      const value = source[key];
      if (value === undefined && !fillMissing)
        throw new BadRequestException(`Feature ${key} is required`);
      result[key] = typeof value === 'boolean' ? value : false;
    }
    return result;
  }

  private async writeAudit(
    tx: Prisma.TransactionClient,
    input: {
      shopId?: string | null;
      actorId: string;
      action: string;
      entityType: string;
      entityId: string;
      before?: unknown;
      after?: unknown;
    },
  ) {
    await tx.audit_logs.create({
      data: {
        shop_id: input.shopId ?? null,
        actor_type: 'user',
        actor_id: input.actorId,
        action: input.action,
        entity_type: input.entityType,
        entity_id: input.entityId,
        before:
          input.before === undefined || input.before === null
            ? Prisma.DbNull
            : (input.before as Prisma.InputJsonValue),
        after:
          input.after === undefined || input.after === null
            ? Prisma.DbNull
            : (input.after as Prisma.InputJsonValue),
      },
    });
  }

  private mapModel(model: ShopModelRecord & { _count?: { shops: number } }) {
    return {
      id: model.id,
      key: model.key,
      name: model.name,
      description: model.description,
      features: this.featureMap(model.features),
      ...(model._count ? { shopCount: model._count.shops } : {}),
      createdAt: model.createdAt,
      updatedAt: model.updatedAt,
    };
  }

  async listModels() {
    const data = await this.database.shop_models.findMany({
      orderBy: [{ name: 'asc' }, { key: 'asc' }],
      include: { _count: { select: { shops: true } } },
    });
    return {
      data: data.map((model) => this.mapModel(model)),
      meta: { page: 1, limit: data.length, total: data.length },
    };
  }

  async createModel(input: ShopModelDto, actorId: string) {
    if (!input.key || !input.name)
      throw new BadRequestException('A model key and name are required');
    const { key, name } = input;
    const features = this.featureMap(input.features ?? {});
    try {
      return await this.database.$transaction(
        async (tx) => {
          const model = await tx.shop_models.create({
            data: {
              key,
              name,
              description: input.description ?? null,
              features,
            },
          });
          await this.writeAudit(tx, {
            actorId,
            action: 'created',
            entityType: 'shop_model',
            entityId: model.id,
            after: { key: model.key, name: model.name, features },
          });
          return this.mapModel(model);
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      )
        throw new ConflictException('A shop model already uses that key');
      throw error;
    }
  }

  async updateModel(id: string, input: ShopModelDto, actorId: string) {
    const current = await this.database.shop_models.findUnique({
      where: { id },
    });
    if (!current) throw new NotFoundException('Shop model not found');
    const update: Prisma.shop_modelsUpdateInput = {};
    if (input.key !== undefined) update.key = input.key;
    if (input.name !== undefined) update.name = input.name;
    if (input.description !== undefined) update.description = input.description;
    if (input.features !== undefined)
      update.features = this.featureMap(input.features);
    if (Object.keys(update).length === 0)
      throw new BadRequestException(
        'Provide at least one model field to update',
      );
    try {
      const result = await this.database.$transaction(
        async (tx) => {
          const model = await tx.shop_models.update({
            where: { id },
            data: update,
          });
          await this.writeAudit(tx, {
            actorId,
            action: 'updated',
            entityType: 'shop_model',
            entityId: model.id,
            before: {
              key: current.key,
              name: current.name,
              description: current.description,
              features: this.featureMap(current.features),
            },
            after: {
              key: model.key,
              name: model.name,
              description: model.description,
              features: this.featureMap(model.features),
            },
          });
          return this.mapModel(model);
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
      if (this.realtime) {
        const assigned = await this.database.shops.findMany({
          where: { businessModelId: id, deletedAt: null },
          select: { id: true },
        });
        for (const shop of assigned) this.notifyShop(shop.id);
      }
      return result;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      )
        throw new ConflictException('A shop model already uses that key');
      throw error;
    }
  }

  async assignModel(
    shopId: string,
    businessModelId: string | null,
    actorId: string,
  ) {
    if (
      businessModelId !== null &&
      (typeof businessModelId !== 'string' || !isUUID(businessModelId))
    ) {
      throw new BadRequestException('A business model ID or null is required');
    }
    const [shop, model] = await Promise.all([
      this.database.shops.findFirst({ where: { id: shopId, deletedAt: null } }),
      businessModelId
        ? this.database.shop_models.findUnique({
            where: { id: businessModelId },
          })
        : Promise.resolve(null),
    ]);
    if (!shop) throw new NotFoundException('Shop not found');
    if (businessModelId && !model)
      throw new NotFoundException('Shop model not found');
    const result = await this.database.$transaction(
      async (tx) => {
        const changed = await tx.shops.updateMany({
          where: {
            id: shopId,
            deletedAt: null,
            businessModelId: shop.businessModelId,
          },
          data: { businessModelId },
        });
        if (!changed.count)
          throw new ConflictException(
            'Shop model assignment changed; reload and retry',
          );
        await this.writeAudit(tx, {
          shopId,
          actorId,
          action: 'business_model_assigned',
          entityType: 'shop',
          entityId: shopId,
          before: { businessModelId: shop.businessModelId },
          after: { businessModelId, modelKey: model?.key ?? null },
        });
        return this.getShopFeaturesWithClient(tx, shopId);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    this.notifyShop(shopId);
    return result;
  }

  async getShopFeatures(shopId: string) {
    return this.getShopFeaturesWithClient(this.database, shopId);
  }

  async kitchenEnabled(shopId: string, tx: Prisma.TransactionClient) {
    const { features } = await this.getShopFeaturesWithClient(tx, shopId);
    return features.kitchenDisplay || features.kitchenTickets;
  }

  private async getShopFeaturesWithClient(
    client: PrismaClient | Prisma.TransactionClient,
    shopId: string,
  ) {
    const shop = await client.shops.findFirst({
      where: { id: shopId, deletedAt: null },
      select: { id: true, businessModelId: true, status: true },
    });
    if (!shop) throw new NotFoundException('Shop not found');
    const [model, rows] = await Promise.all([
      shop.businessModelId
        ? client.shop_models.findUnique({ where: { id: shop.businessModelId } })
        : Promise.resolve(null),
      client.shop_feature_overrides.findMany({ where: { shopId } }),
    ]);
    const defaults = model
      ? this.featureMap(model.features)
      : this.featureMap({});
    const overrides = Object.fromEntries(
      rows.map((row) => [row.featureKey, row.enabled]),
    ) as Partial<ShopFeatureMap>;
    const features = {} as ShopFeatureMap;
    const sources = {} as Record<ShopFeature, OverrideSource>;
    for (const key of SHOP_FEATURE_KEYS) {
      if (overrides[key] !== undefined) {
        features[key] = overrides[key]!;
        sources[key] = 'shop_override';
      } else if (model && defaults[key]) {
        features[key] = true;
        sources[key] = 'business_model';
      } else if (!model && LEGACY_SHOP_FEATURE_DEFAULTS[key]) {
        features[key] = true;
        sources[key] = 'legacy_default';
      } else {
        features[key] = false;
        sources[key] = 'off';
      }
    }
    return {
      shopId,
      businessModelId: shop.businessModelId,
      status: shop.status,
      model: model ? { id: model.id, key: model.key, name: model.name } : null,
      features,
      overrides,
      sources,
    };
  }

  async updateOverrides(
    shopId: string,
    overrides: Record<string, unknown>,
    actorId: string,
  ) {
    if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides))
      throw new BadRequestException('Overrides must be an object');
    await this.assertShop(shopId);
    const changes = Object.entries(overrides);
    if (changes.length === 0)
      throw new BadRequestException('Provide at least one feature override');
    for (const [key, enabled] of changes) {
      if (!this.hasFeature(key))
        throw new BadRequestException(`Unknown shop feature: ${key}`);
      if (enabled !== null && typeof enabled !== 'boolean')
        throw new BadRequestException(
          `Feature ${key} must be true, false, or null`,
        );
    }

    await this.database.$transaction(
      async (tx) => {
        for (const [key, enabled] of changes) {
          const current = await tx.shop_feature_overrides.findUnique({
            where: { shopId_featureKey: { shopId, featureKey: key } },
          });
          if (enabled === null) {
            if (!current) continue;
            await tx.shop_feature_overrides.delete({
              where: { id: current.id },
            });
            await this.writeAudit(tx, {
              shopId,
              actorId,
              action: 'feature_override_reset',
              entityType: 'shop_feature_override',
              entityId: shopId,
              before: { feature: key, enabled: current.enabled },
              after: {
                feature: key,
                source: 'business_model_or_legacy_default',
              },
            });
            continue;
          }
          const enabledValue = enabled as boolean;
          const saved = await tx.shop_feature_overrides.upsert({
            where: { shopId_featureKey: { shopId, featureKey: key } },
            create: {
              shopId,
              featureKey: key,
              enabled: enabledValue,
              updatedBy: actorId,
            },
            update: {
              enabled: enabledValue,
              updatedBy: actorId,
              updatedAt: new Date(),
            },
          });
          if (current?.enabled === enabledValue) continue;
          await this.writeAudit(tx, {
            shopId,
            actorId,
            action: 'feature_override_set',
            entityType: 'shop_feature_override',
            entityId: saved.id,
            before: current ? { feature: key, enabled: current.enabled } : null,
            after: { feature: key, enabled: enabledValue },
          });
        }
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    this.notifyShop(shopId);
    return this.getShopFeatures(shopId);
  }

  async isEnabled(shopId: string, feature: ShopFeature) {
    const state = await this.getShopFeatures(shopId);
    return state.features[feature];
  }

  private async assertShop(shopId: string) {
    const shop = await this.database.shops.findFirst({
      where: { id: shopId, deletedAt: null },
      select: { id: true },
    });
    if (!shop) throw new NotFoundException('Shop not found');
  }

  async operatingPolicy(
    { id, model }: { id: string; model: boolean },
    change?: { input: OperatingPolicyDto; actorId: string },
  ) {
    const table = model ? Prisma.sql`shop_models` : Prisma.sql`shops`;
    const columns = Prisma.join(policyKeys.map((k) => Prisma.raw(k)));
    const filter = model ? Prisma.empty : Prisma.sql` AND deleted_at IS NULL`;
    return this.database.$transaction(async (tx) => {
      const read = async () => {
        const [row] = await tx.$queryRaw<
          OperatingPolicyDto[]
        >`SELECT ${columns} FROM ${table} WHERE id=${id}::uuid ${filter} FOR UPDATE`;
        if (!row) throw new NotFoundException('Policy target not found');
        return row;
      };
      let values = await read();
      if (change) {
        const keys = policyKeys.filter(
          (key) => change.input[key] !== undefined,
        );
        if (
          !keys.length ||
          (model && keys.some((k) => change.input[k] === null))
        )
          throw new BadRequestException('Provide valid policy values');
        const fields = keys.map(
          (k) => Prisma.sql`${Prisma.raw(k)}=${change.input[k]}`,
        );
        await tx.$executeRaw`UPDATE ${table} SET ${Prisma.join(fields)} WHERE id=${id}::uuid`;
        const after = await read();
        await this.writeAudit(tx, {
          actorId: change.actorId,
          shopId: model ? null : id,
          action: 'operating_policy.updated',
          entityType: model ? 'shop_model' : 'shop',
          entityId: id,
          before: values,
          after,
        });
        values = after;
      }
      const defaults = model
        ? null
        : ((
            await tx.$queryRaw<
              OperatingPolicyDto[]
            >`SELECT ${columns} FROM shop_models WHERE id=(SELECT business_model_id FROM shops WHERE id=${id}::uuid)`
          )[0] ?? {
            cutoff_minutes: 0,
            reserve_minutes: 30,
            hold_minutes: 15,
            deduct_at: 'completion',
            below_cost: 'approval',
            allow_shortage: false,
          });
      return { values, defaults };
    });
  }
}

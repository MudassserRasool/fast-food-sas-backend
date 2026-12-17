import { DomainStatus } from '../../common/constants/shop-state';
import { ToneService } from '../tone/tone.service';
import { CreateShopDto } from './dto/create-shop.dto';
import { UpdateShopDto } from './dto/update-shop.dto';
import { normalizePhone } from '../../common/utils/phone';
import { PlatformSettingsService } from '../platform-settings/platform-settings.service';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { hash } from 'bcrypt';
import { randomBytes } from 'node:crypto';
import { domainToASCII } from 'node:url';
import { ShopRepository } from './shop.repository';
import { ShopStatus } from '../../common/constants/access';
import {
  PublicShopState,
  SuspensionMode,
} from '../../common/constants/shop-state';
import { resolveShopState } from '../../common/utils/shop-state';
import { Shop } from './entities/shop.entity';
import { RealtimeService } from '../../core/realtime/realtime.service';

@Injectable()
export class ShopService {
  constructor(
    private readonly repository: ShopRepository,
    private readonly settings: PlatformSettingsService,
    private readonly tones: ToneService,
    private readonly realtime: RealtimeService,
  ) {}

  async create(input: CreateShopDto, adminId: string) {
    const { shopkeeperEmail, ...fields } = input;
    const shop = {
      ...fields,
      phone: normalizePhone(fields.phone),
      whatsappNumber: normalizePhone(fields.whatsappNumber),
    };
    if (!shopkeeperEmail) return this.repository.create(shop);
    return this.repository.createWithShopkeeper(shop, {
      email: shopkeeperEmail.trim().toLowerCase(),
      passwordSetupAdminId: adminId,
      passwordHash: await hash(randomBytes(32).toString('base64url'), 12),
    });
  }

  list(page: number, limit: number, status?: ShopStatus) {
    return this.repository.list(page, limit, status);
  }

  async update(id: string, input: UpdateShopDto) {
    const current = await this.get(id);
    if (input.notificationToneId)
      await this.tones.get(input.notificationToneId);
    if (
      input.domainStatus === DomainStatus.Connected &&
      !(input.customDomain ?? current.customDomain)
    ) {
      throw new BadRequestException(
        'Set a hostname before connecting a domain',
      );
    }
    const changes = { ...input };
    if (changes.phone) changes.phone = normalizePhone(changes.phone);
    if (changes.whatsappNumber)
      changes.whatsappNumber = normalizePhone(changes.whatsappNumber);
    if (changes.customDomain)
      changes.customDomain = this.normalizeDomain(changes.customDomain);
    return this.repository.update(id, changes);
  }

  async get(id: string) {
    const shop = await this.repository.findById(id);
    if (!shop) throw new NotFoundException('Shop not found');
    return shop;
  }

  async requestReload(id: string) {
    const shop = await this.get(id);
    this.realtime.requestShopReload(shop.id);
    return { requested: true };
  }

  async publicBySlug(slug: string) {
    return this.publicInfo(await this.repository.findBySlug(slug));
  }

  async publicByDomain(hostname: string) {
    const domain = this.normalizeDomain(hostname);
    return this.publicInfo(await this.repository.findByDomain(domain));
  }

  normalizeDomain(hostname: string) {
    if (typeof hostname !== 'string')
      throw new BadRequestException('A hostname is required');
    const domain = domainToASCII(
      hostname.trim().toLowerCase().replace(/\.$/, ''),
    );
    if (
      !domain ||
      domain.includes('/') ||
      domain.includes(':') ||
      !domain.includes('.') ||
      domain.length > 253
    ) {
      throw new BadRequestException('A valid hostname is required');
    }
    return domain;
  }

  private async publicInfo(shop: Shop | null) {
    if (!shop) throw new NotFoundException('Shop not found');
    const settings = await this.settings.get();
    const state = resolveShopState(
      shop.status,
      shop.suspensionModeOverride as SuspensionMode | null,
      (settings?.defaultSuspensionMode as SuspensionMode | undefined) ??
        SuspensionMode.BlockCheckout,
    );
    if (
      [
        PublicShopState.Pending,
        PublicShopState.HideProducts,
        PublicShopState.Offline,
      ].includes(state)
    ) {
      return {
        id: shop.id,
        slug: shop.slug,
        name: shop.name,
        state,
        message: 'This storefront is currently unavailable',
      };
    }
    return {
      id: shop.id,
      slug: shop.slug,
      name: shop.name,
      accentColor: shop.accentColor,
      logoUrl: shop.logoPath,
      state,
      whatsappNumber: shop.whatsappNumber,
      paymentInstructions: shop.paymentInstructions,
    };
  }

  async transition(
    id: string,
    action: 'approve' | 'suspend' | 'reactivate',
    reason: string | undefined,
    actorId: string,
  ) {
    const shop = await this.get(id);
    const expected =
      action === 'approve'
        ? ShopStatus.Pending
        : action === 'reactivate'
          ? ShopStatus.Suspended
          : ShopStatus.Approved;
    const next =
      action === 'suspend' ? ShopStatus.Suspended : ShopStatus.Approved;
    if (action === 'suspend' && !reason?.trim())
      throw new BadRequestException('A suspension reason is required');
    if (
      shop.status !== expected ||
      !(await this.repository.changeStatus(
        id,
        expected,
        next,
        action === 'suspend' ? reason!.trim() : null,
        actorId,
      ))
    ) {
      throw new ConflictException('Shop status transition is not allowed');
    }
    const updated = await this.get(id);
    const settings = await this.settings.get();
    const state = resolveShopState(
      updated.status,
      updated.suspensionModeOverride as SuspensionMode | null,
      (settings?.defaultSuspensionMode as SuspensionMode | undefined) ??
        SuspensionMode.BlockCheckout,
    );
    this.realtime.publish('shop.state_changed', {
      shopId: id,
      toneId: updated.notificationToneId,
      state,
    });
    if (updated.status === ShopStatus.Suspended)
      this.realtime.disconnectShop(id);
    return updated;
  }
}

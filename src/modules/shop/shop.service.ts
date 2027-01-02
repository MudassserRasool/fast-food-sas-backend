import {
  StorageService,
  StorageVisibility,
} from '../../core/storage/storage.service';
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
import {
  resolveRoutingTargetAddresses,
  verifyDomainHttps,
  verifyDomainRouting,
} from './domain-verifier';

@Injectable()
export class ShopService {
  constructor(
    private readonly repository: ShopRepository,
    private readonly settings: PlatformSettingsService,
    private readonly tones: ToneService,
    private readonly realtime: RealtimeService,
    private readonly storage: StorageService,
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

  async domainRequests(shopId: string) {
    const routingTarget = (process.env.STOREFRONT_PUBLIC_HOST ?? '')
      .trim()
      .replace(/\.$/, '')
      .toLowerCase();
    const records = await this.repository.listDomains(shopId);
    const { ipv4: routingIpv4, ipv6: routingIpv6 } =
      await resolveRoutingTargetAddresses(routingTarget);
    return records.map((domain) => ({
      ...domain,
      routing_target: routingTarget,
      routing_ipv4: routingIpv4,
      routing_ipv6: routingIpv6,
    }));
  }

  async retryDomain(shopId: string, domainId: string) {
    const domain = await this.repository.getPendingDomain(shopId, domainId);
    if (!domain || domain.check_attempts >= 10)
      throw new NotFoundException(
        'Pending domain request not found or retry limit reached',
      );
    let error: string | null = null;
    try {
      if (domain.state === 'certificate_pending')
        await verifyDomainHttps(domain.hostname);
      else
        await verifyDomainRouting(
          domain.hostname,
          domain.ownership_token,
          process.env.STOREFRONT_PUBLIC_HOST ?? '',
        );
    } catch (cause) {
      error =
        cause instanceof Error ? cause.message : 'DNS ownership check failed';
    }
    if (error)
      return this.repository.recordDomainCheck(shopId, domainId, error);
    if (domain.state === 'certificate_pending')
      return this.repository.activateDomain(shopId, domainId);
    return this.repository.markCertificatePending(domainId, 'pending');
  }

  cancelDomain(shopId: string, domainId: string) {
    return this.repository.cancelDomain(shopId, domainId);
  }

  async certificateApproved(hostname: string) {
    const domain = this.normalizeDomain(hostname);
    if (!(await this.repository.certificateApproved(domain)))
      throw new NotFoundException('Certificate request is not approved');
    return { approved: true };
  }

  async update(id: string, input: UpdateShopDto) {
    const current = await this.get(id);
    if (input.notificationToneId)
      await this.tones.get(input.notificationToneId);
    // A public API write must never be able to assert ownership or TLS.
    // Only the domain verifier may promote a hostname to `connected`.
    if (input.domainStatus === DomainStatus.Connected)
      throw new BadRequestException(
        'Domains become connected only after ownership, DNS, and HTTPS verification',
      );
    const changes = { ...input };
    delete changes.domainStatus;
    if (changes.phone) changes.phone = normalizePhone(changes.phone);
    if (changes.whatsappNumber)
      changes.whatsappNumber = normalizePhone(changes.whatsappNumber);
    const persisted: Partial<Shop> = { ...changes };
    if (changes.customDomain !== undefined) {
      const requestedDomain = changes.customDomain
        ? this.normalizeDomain(changes.customDomain)
        : null;
      if (requestedDomain && requestedDomain !== current.customDomain) {
        await this.repository.registerDomain(id, requestedDomain);
        delete persisted.customDomain;
        delete persisted.domainStatus;
      } else {
        if (!requestedDomain && current.customDomain)
          await this.repository.removeCurrentDomain(id, current.customDomain);
        persisted.customDomain = requestedDomain;
        if (persisted.customDomain !== current.customDomain) {
          persisted.domainStatus = persisted.customDomain
            ? DomainStatus.Pending
            : DomainStatus.NotSet;
        }
      }
    }
    return this.repository.update(id, persisted);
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

  async uploadLogo(id: string, bytes: Buffer, mime: string) {
    const png =
      mime === 'image/png' &&
      bytes
        .subarray(0, 8)
        .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const jpeg =
      mime === 'image/jpeg' &&
      bytes[0] === 255 &&
      bytes[1] === 216 &&
      bytes[2] === 255;
    if ((!png && !jpeg) || bytes.length > 5 * 1024 * 1024)
      throw new BadRequestException('Choose a PNG or JPEG logo up to 5 MB');

    await this.get(id);
    const path = await this.storage.write({
      ownerId: id,
      resourceId: 'logo',
      bytes,
      extension: png ? 'png' : 'jpg',
      visibility: StorageVisibility.Public,
    });
    let previous: string | null;
    try {
      previous = await this.repository.replaceLogo(id, path);
    } catch (error) {
      await this.storage.remove(path).catch(() => undefined);
      throw error;
    }
    if (previous) await this.storage.remove(previous).catch(() => undefined);
    return this.get(id);
  }

  async readLogo(id: string) {
    const { logoPath } = await this.get(id);
    if (!logoPath) throw new NotFoundException('Shop logo not found');
    const bytes = await this.storage
      .read(logoPath)
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT')
          throw new NotFoundException('Shop logo not found');
        throw error;
      });
    return {
      bytes,
      mime: logoPath.endsWith('.png') ? 'image/png' : 'image/jpeg',
    };
  }

  async publicBySlug(slug: string) {
    return this.publicInfo(await this.repository.findBySlug(slug));
  }

  async publicByDomain(hostname: string) {
    const domain = this.normalizeDomain(hostname);
    const resolution = await this.repository.resolveDomain(domain);
    if (resolution.state === 'redirect' && resolution.primaryHostname)
      return { state: 'redirect', primaryHostname: resolution.primaryHostname };
    if (resolution.state !== 'active')
      throw new NotFoundException('Shop not found');
    return this.publicInfo(resolution.shop);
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
    const publicShop = {
      id: shop.id,
      slug: shop.slug,
      name: shop.name,
      businessModelKey: await this.repository.publicBusinessModelKey(
        shop.businessModelId ?? null,
      ),
      logoUrl: shop.logoPath
        ? `shops/${shop.id}/logo?v=${encodeURIComponent(shop.logoPath.split('/').at(-1)!)}`
        : null,
      state,
    };
    if (
      [
        PublicShopState.Pending,
        PublicShopState.HideProducts,
        PublicShopState.Offline,
      ].includes(state)
    ) {
      return {
        ...publicShop,
        message: 'This storefront is currently unavailable',
      };
    }
    return {
      ...publicShop,
      accentColor: shop.accentColor,
      storeTheme: shop.storeTheme,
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

import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { CustomerRepository } from '../customer/customer.repository';
import { CustomerService } from '../customer/customer.service';
import { BlockedNumberRepository } from '../blocked-number/blocked-number.repository';
import { BlockedNumberService } from '../blocked-number/blocked-number.service';
import { OrderRepository } from '../order/order.repository';
import { OrderService } from '../order/order.service';
import { PaymentMethod } from '../order/order.constants';
import {
  verifyDomainHttps,
  verifyDomainOwnership,
  verifyDomainRouting,
  type DomainChecks,
} from './domain-verifier';
import { ShopRepository } from './shop.repository';

const integrationUrl = process.env.PHASE1_INTEGRATION_DATABASE_URL;
if (integrationUrl) process.env.DATABASE_URL = integrationUrl;

const integrationDescribe = integrationUrl ? describe : describe.skip;

integrationDescribe(
  'domain switch with live database and checkout concurrency',
  () => {
    let database: PrismaClient;

    beforeAll(async () => {
      database = new PrismaClient();
      await database.$connect();
    });

    afterAll(async () => {
      await database?.$disconnect();
    });

    it('keeps the old primary on DNS/TLS failure, switches during checkout once, redirects, then revokes lost ownership', async () => {
      const suffix = randomUUID().slice(0, 8);
      const slug = `phase1-switch-${suffix}`;
      const oldHost = `old-${suffix}.fixture.test`;
      const newHost = `new-${suffix}.fixture.test`;
      const token = `owned-${suffix}`;
      let shopId = '';

      try {
        const shop = await database.shops.create({
          data: {
            slug,
            name: 'Switch fixture',
            ownerName: 'Synthetic owner',
            status: 'approved',
            customDomain: oldHost,
            domainStatus: 'connected',
          },
        });
        shopId = shop.id;
        const category = await database.categories.create({
          data: { shopId, name: 'Fixture menu' },
        });
        const product = await database.products.create({
          data: {
            shopId,
            categoryId: category.id,
            name: 'Checkout fixture item',
            priceMinor: 2400,
            prepTimeMinutes: 12,
          },
        });
        const oldDomain = await database.shop_domains.create({
          data: {
            shop_id: shop.id,
            hostname: oldHost,
            state: 'active',
            ownership_token: `old-${suffix}`,
            verified_at: new Date(),
          },
        });
        const pending = await database.shop_domains.create({
          data: {
            shop_id: shop.id,
            hostname: newHost,
            state: 'pending',
            ownership_token: token,
          },
        });

        const checks: DomainChecks = {
          txt: (name) =>
            Promise.resolve(
              name === `_foodsaas-verify.${newHost}` ? [[token]] : [],
            ),
          cname: () => Promise.resolve(['edge.fixture.test.']),
          ipv4: () => Promise.resolve([]),
          ipv6: () => Promise.resolve([]),
          https: () => Promise.resolve(true),
        };
        const failedDns = {
          ...checks,
          cname: () => Promise.resolve(['wrong.fixture.test.']),
        };
        await expect(
          verifyDomainRouting(newHost, token, 'edge.fixture.test', failedDns),
        ).rejects.toThrow('Point');
        await expect(
          verifyDomainHttps(newHost, {
            ...checks,
            https: () => Promise.resolve(false),
          }),
        ).rejects.toThrow('HTTPS did not return');
        expect(
          (await database.shops.findUniqueOrThrow({ where: { id: shop.id } }))
            .customDomain,
        ).toBe(oldHost);
        expect(
          (
            await database.shop_domains.findUniqueOrThrow({
              where: { id: pending.id },
            })
          ).state,
        ).toBe('pending');

        await verifyDomainOwnership(newHost, token, checks.txt);
        await verifyDomainRouting(newHost, token, 'edge.fixture.test', checks);
        await new ShopRepository(database).markCertificatePending(
          pending.id,
          'pending',
        );
        expect(
          await new ShopRepository(database).certificateApproved(newHost),
        ).toBe(true);
        await verifyDomainHttps(newHost, checks);

        const customers = new CustomerService(
          new CustomerRepository(database),
          {} as never,
          { publish: jest.fn(), disconnectCustomerSession: jest.fn() } as never,
        );
        let checkoutReachedCustomerWrite!: () => void;
        let releaseCheckout!: () => void;
        const customerWriteReached = new Promise<void>((resolve) => {
          checkoutReachedCustomerWrite = resolve;
        });
        const checkoutGate = new Promise<void>((resolve) => {
          releaseCheckout = resolve;
        });
        const customerDependency = {
          recordOrderCustomer: async (
            ...args: Parameters<CustomerService['recordOrderCustomer']>
          ) => {
            checkoutReachedCustomerWrite();
            await checkoutGate;
            return customers.recordOrderCustomer(...args);
          },
        } as unknown as CustomerService;
        const config = {
          get: (key: string) =>
            key === 'PUBLIC_API_URL'
              ? 'https://edge.fixture.test/api/v1'
              : undefined,
          getOrThrow: () => '0123456789abcdef0123456789abcdef',
        };
        const orders = new OrderService(
          new OrderRepository(database),
          customerDependency,
          new BlockedNumberService(new BlockedNumberRepository(database)),
          {} as never,
          {} as never,
          config as never,
          { publish: jest.fn() } as never,
        );
        const checkoutInput = {
          items: [{ productId: product.id, quantity: 1 }],
          paymentMethod: PaymentMethod.CashOnDelivery,
          phone: '+923001234567',
          name: 'Synthetic buyer',
        };
        const checkout = orders.checkout(
          slug,
          `switch-${suffix}`,
          checkoutInput,
        );
        await customerWriteReached;
        const activation = new ShopRepository(database).activateDomain(
          shop.id,
          pending.id,
        );
        await new Promise<void>((resolve) => setImmediate(resolve));
        releaseCheckout();
        const [placed] = await Promise.all([checkout, activation]);
        const replay = await orders.checkout(
          slug,
          `switch-${suffix}`,
          checkoutInput,
        );
        expect(replay).toEqual(placed);
        expect(
          await database.orders.count({ where: { shop_id: shop.id } }),
        ).toBe(1);

        const repository = new ShopRepository(database);
        expect(await repository.certificateApproved(newHost)).toBe(true);
        expect(await repository.certificateApproved(oldHost)).toBe(true);
        expect(await repository.resolveDomain(oldHost)).toMatchObject({
          state: 'redirect',
          primaryHostname: newHost,
        });
        expect(await repository.resolveDomain(newHost)).toMatchObject({
          state: 'active',
          primaryHostname: newHost,
        });

        const lostOwnership = { ...checks, txt: () => Promise.resolve([]) };
        await expect(
          verifyDomainOwnership(oldHost, `old-${suffix}`, lostOwnership.txt),
        ).rejects.toThrow('Add the TXT record');
        await repository.recheckDomain(
          oldDomain.id,
          'redirect',
          'Ownership TXT record missing',
        );
        await repository.recheckDomain(
          oldDomain.id,
          'redirect',
          'Ownership TXT record missing',
        );
        await repository.recheckDomain(
          oldDomain.id,
          'redirect',
          'Ownership TXT record missing',
        );
        expect(await repository.resolveDomain(oldHost)).toMatchObject({
          state: 'revoked',
          primaryHostname: null,
        });
        expect(await repository.certificateApproved(oldHost)).toBe(false);
        expect((await repository.resolveDomain(newHost)).state).toBe('active');
      } finally {
        if (shopId) {
          await database.audit_logs.deleteMany({ where: { shop_id: shopId } });
          await database.idempotency_records.deleteMany({
            where: { shop_id: shopId },
          });
          await database.order_items.deleteMany({ where: { shop_id: shopId } });
          await database.orders.deleteMany({ where: { shop_id: shopId } });
          await database.order_counters.deleteMany({
            where: { shop_id: shopId },
          });
          await database.products.deleteMany({ where: { shopId } });
          await database.categories.deleteMany({ where: { shopId } });
          await database.shop_domains.deleteMany({
            where: { shop_id: shopId },
          });
          await database.customers.deleteMany({ where: { shopId } });
          await database.shops.deleteMany({ where: { id: shopId } });
        }
      }
    });
  },
);

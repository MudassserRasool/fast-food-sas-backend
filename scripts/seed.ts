import { PrismaClient } from '@prisma/client';

export async function seed() {
  const url = URL.parse(process.env.DATABASE_URL ?? '');
  if (!url || !['/food_dev', '/food_test'].includes(url.pathname)) {
    throw new Error('Fixtures require a food_dev or food_test database');
  }
  const database = new PrismaClient();
  try {
    await database.$transaction(async (manager) => {
      await manager.tones.createMany({
        data: [
          {
            id: '00000000-0000-4000-8000-000000000001',
            name: 'Fixture chime',
            filePath: 'fixtures/chime.wav',
          },
        ],
        skipDuplicates: true,
      });
      await manager.platform_settings.createMany({
        data: [
          {
            id: '00000000-0000-4000-8000-000000000002',
            defaultSuspensionMode: 'block_checkout',
          },
        ],
        skipDuplicates: true,
      });
      await manager.shops.createMany({
        data: [
          {
            id: '00000000-0000-4000-8000-000000000011',
            slug: 'fixture-approved',
            name: 'Fixture Approved',
            ownerName: 'Fixture Owner',
            status: 'approved',
            suspensionReason: null,
            suspendedAt: null,
            notificationToneId: '00000000-0000-4000-8000-000000000001',
          },
          {
            id: '00000000-0000-4000-8000-000000000012',
            slug: 'fixture-pending',
            name: 'Fixture Pending',
            ownerName: 'Fixture Owner',
            status: 'pending',
            suspensionReason: null,
            suspendedAt: null,
            notificationToneId: null,
          },
          {
            id: '00000000-0000-4000-8000-000000000013',
            slug: 'fixture-suspended',
            name: 'Fixture Suspended',
            ownerName: 'Fixture Owner',
            status: 'suspended',
            suspensionReason: 'Fixture suspension',
            suspendedAt: '2026-12-15T00:00:00Z',
            notificationToneId: null,
          },
        ],
        skipDuplicates: true,
      });
      await manager.users.createMany({
        data: [
          {
            id: '00000000-0000-4000-8000-000000000021',
            email: 'admin@fixture.invalid',
            passwordHash: 'fixture-disabled',
            role: 'super_admin',
            shopId: null,
            status: 'disabled',
          },
          {
            id: '00000000-0000-4000-8000-000000000022',
            email: 'shopkeeper@fixture.invalid',
            passwordHash: 'fixture-disabled',
            role: 'shopkeeper',
            shopId: '00000000-0000-4000-8000-000000000011',
            status: 'disabled',
          },
        ],
        skipDuplicates: true,
      });
      await manager.customers.createMany({
        data: [
          {
            id: '00000000-0000-4000-8000-000000000031',
            shopId: '00000000-0000-4000-8000-000000000011',
            name: 'Fixture Customer',
            phoneE164: '+12025550101',
          },
        ],
        skipDuplicates: true,
      });
      await manager.blocked_numbers.createMany({
        data: [
          {
            id: '00000000-0000-4000-8000-000000000041',
            shopId: '00000000-0000-4000-8000-000000000011',
            phoneE164: '+12025550102',
            reason: 'Fixture block',
            blockedByUserId: '00000000-0000-4000-8000-000000000022',
          },
        ],
        skipDuplicates: true,
      });
      await manager.categories.createMany({
        data: [
          {
            id: '00000000-0000-4000-8000-000000000051',
            shopId: '00000000-0000-4000-8000-000000000011',
            name: 'Fixture Menu',
          },
        ],
        skipDuplicates: true,
      });
      await manager.products.createMany({
        data: [
          {
            id: '00000000-0000-4000-8000-000000000061',
            shopId: '00000000-0000-4000-8000-000000000011',
            categoryId: '00000000-0000-4000-8000-000000000051',
            name: 'Fixture Burger',
            priceMinor: 35000,
            prepTimeMinutes: 20,
          },
        ],
        skipDuplicates: true,
      });
      const customer = await manager.customers.findUniqueOrThrow({
        where: { id: '00000000-0000-4000-8000-000000000031' },
      });
      const product = await manager.products.findUniqueOrThrow({
        where: {
          id: '00000000-0000-4000-8000-000000000061',
          shopId: customer.shopId,
        },
      });
      for (const [index, status] of [
        'pending',
        'in_progress',
        'done',
        'rejected',
      ].entries()) {
        const number = index + 1;
        const order_id = '00000000-0000-4000-8000-00000000007' + number;
        const shop_id = customer.shopId;
        await manager.orders.createMany({
          skipDuplicates: true,
          data: {
            id: order_id,
            shop_id,
            order_number: 'FIXTURE-' + number,
            customer_id: customer.id,
            customer_name: customer.name,
            customer_phone: customer.phoneE164,
            payment_method: 'cod',
            status,
            rejection_reason:
              status === 'rejected' ? 'Fixture rejection' : null,
            subtotal_minor: 35000,
            total_minor: 35000,
            estimated_minutes_auto: 20,
            estimated_minutes_effective: 20,
            accepted_at: ['in_progress', 'done'].includes(status)
              ? new Date('2026-12-15T00:10:00Z')
              : null,
            completed_at:
              status === 'done' ? new Date('2026-12-15T00:30:00Z') : null,
            rejected_at:
              status === 'rejected' ? new Date('2026-12-15T00:15:00Z') : null,
          },
        });
        await manager.order_items.createMany({
          skipDuplicates: true,
          data: {
            id: '00000000-0000-4000-8000-00000000008' + number,
            shop_id,
            order_id,
            product_id: product.id,
            name: product.name,
            unit_price_minor: product.priceMinor,
            quantity: 1,
            prep_time_minutes: product.prepTimeMinutes,
            line_total_minor: product.priceMinor,
          },
        });
      }
    });
  } finally {
    await database.$disconnect();
  }
}

if (require.main === module)
  void seed().catch((error: unknown) => {
    console.error(
      error instanceof Error ? error.message : 'Fixture seed failed',
    );
    process.exitCode = 1;
  });

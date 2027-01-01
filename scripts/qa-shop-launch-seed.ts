import { hash } from 'bcrypt';
import { PrismaClient } from '@prisma/client';

const database = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
const passwordHash = hash(process.env.QA_PASSWORD ?? '', 12);

async function main() {
  const password = await passwordHash;
  await database.tones.create({ data: { name: 'QA tone', filePath: 'qa/tone.wav' } });
  const shops = [
    { id: 'a1000000-0000-4000-8000-000000000001', slug: 'qa-fast-food', name: 'QA Fast Food', ownerName: 'QA Owner One', storeTheme: 'restaurant' },
    { id: 'a1000000-0000-4000-8000-000000000002', slug: 'qa-kiryana', name: 'QA Kiryana', ownerName: 'QA Owner Two', storeTheme: 'pansari' },
  ] as const;
  for (const shop of shops) {
    await database.shops.create({ data: { ...shop, status: 'approved' } });
    await database.users.create({
      data: {
        email: `${shop.slug}@example.invalid`, passwordHash: password,
        role: 'shopkeeper', shopId: shop.id, status: 'active',
      },
    });
  }
  await database.users.create({
    data: { email: 'qa-admin@example.invalid', passwordHash: password, role: 'super_admin', status: 'active' },
  });
  await database.platform_settings.create({ data: { defaultSuspensionMode: 'block_checkout' } });
  console.log('Seeded two synthetic shops, two owners and one super admin.');
}

main().finally(() => database.$disconnect());

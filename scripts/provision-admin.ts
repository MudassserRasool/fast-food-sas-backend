import { hash } from 'bcrypt';
import { PrismaClient } from '@prisma/client';

async function provisionAdmin() {
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !email.includes('@') || !password || password.length < 12) {
    throw new Error(
      'ADMIN_EMAIL and ADMIN_PASSWORD (at least 12 characters) are required',
    );
  }
  const passwordHash = await hash(password, 12);
  const database = new PrismaClient();
  try {
    await database.users.create({
      data: { email, passwordHash, role: 'super_admin', status: 'active' },
    });
    console.log('Administrator created');
  } finally {
    await database.$disconnect();
  }
}

void provisionAdmin().catch(() => {
  console.error(
    'Administrator provisioning failed. Check configuration and email uniqueness.',
  );
  process.exitCode = 1;
});

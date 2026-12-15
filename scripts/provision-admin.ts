import { hash } from 'bcrypt';
import { DataSource } from 'typeorm';
import { databaseOptions } from '../src/core/database/database-options';

async function provisionAdmin() {
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !email.includes('@') || !password || password.length < 12) {
    throw new Error(
      'ADMIN_EMAIL and ADMIN_PASSWORD (at least 12 characters) are required',
    );
  }
  const passwordHash = await hash(password, 12);
  const database = await new DataSource(
    databaseOptions(process.env),
  ).initialize();
  try {
    await database.query(
      "INSERT INTO users (email,password_hash,role,status) VALUES ($1,$2,'super_admin','active')",
      [email, passwordHash],
    );
    console.log('Administrator created');
  } finally {
    await database.destroy();
  }
}

void provisionAdmin().catch(() => {
  console.error(
    'Administrator provisioning failed. Check configuration and email uniqueness.',
  );
  process.exitCode = 1;
});

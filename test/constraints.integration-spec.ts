import { resetTestDatabase } from './reset-database';
import { seed } from '../scripts/seed';
import { DataSource } from 'typeorm';
import { databaseOptions } from '../src/core/database/database-options';
import { testDatabaseUrl } from './test-database';

describe('Core constraints', () => {
  let database: DataSource;
  beforeAll(async () => {
    database = await new DataSource(
      databaseOptions({ DATABASE_URL: testDatabaseUrl() }),
    ).initialize();
    await resetTestDatabase(database);
    await database.runMigrations();
    await database.query(
      "INSERT INTO shops (id,slug,name,owner_name) VALUES ('10000000-0000-4000-8000-000000000001','constraint-a','A','A'), ('10000000-0000-4000-8000-000000000002','constraint-b','B','B')",
    );
    await database.query(
      "INSERT INTO categories (id,shop_id,name) VALUES ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','Menu')",
    );

    await database.query(`INSERT INTO products (id,shop_id,category_id,name,price_minor,prep_time_minutes) VALUES ('30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','Burger',100,10);
    INSERT INTO customers (id,shop_id,name,phone_e164) VALUES ('40000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','A','+12025550100');
    INSERT INTO orders (id,shop_id,order_number,customer_name,customer_phone,payment_method,subtotal_minor,total_minor,estimated_minutes_auto,estimated_minutes_effective) VALUES
    ('50000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','FIRST','A','+12025550100','cod',100,100,10,10),
    ('50000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002','SECOND','A','+12025550100','cod',100,100,10,10)`);
  });
  afterAll(async () => {
    await resetTestDatabase(database);
    await database.destroy();
  });

  it.each([
    [
      "INSERT INTO product_images (shop_id,product_id,file_path,position) VALUES ('10000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000001','image.png',0)",
    ],
    [
      "INSERT INTO orders (shop_id,order_number,customer_id,customer_name,customer_phone,payment_method,subtotal_minor,total_minor,estimated_minutes_auto,estimated_minutes_effective) VALUES ('10000000-0000-4000-8000-000000000002','WRONG','40000000-0000-4000-8000-000000000001','A','+12025550101','cod',100,100,10,10)",
    ],
    [
      "INSERT INTO order_items (shop_id,order_id,name,unit_price_minor,quantity,prep_time_minutes,line_total_minor) VALUES ('10000000-0000-4000-8000-000000000002','50000000-0000-4000-8000-000000000001','A',100,1,10,100)",
    ],
    [
      "INSERT INTO order_items (shop_id,order_id,product_id,name,unit_price_minor,quantity,prep_time_minutes,line_total_minor) VALUES ('10000000-0000-4000-8000-000000000002','50000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000001','A',100,1,10,100)",
    ],
    [
      "INSERT INTO receipts (shop_id,order_id,file_path,share_token_hash,expires_at,order_revision) VALUES ('10000000-0000-4000-8000-000000000002','50000000-0000-4000-8000-000000000001','receipt.pdf','token',now(),1)",
    ],
  ])('rejects a cross-shop reference through %s', async (sql) => {
    await expect(database.query(sql)).rejects.toMatchObject({ code: '23503' });
  });

  it('seeds twice without duplicating fixture records', async () => {
    const previous = process.env.DATABASE_URL;
    process.env.DATABASE_URL = testDatabaseUrl();
    try {
      await seed();
      const first: unknown = await database.query(
        'SELECT (SELECT count(*) FROM shops) AS shops, (SELECT count(*) FROM orders) AS orders',
      );
      await seed();
      expect(
        await database.query(
          'SELECT (SELECT count(*) FROM shops) AS shops, (SELECT count(*) FROM orders) AS orders',
        ),
      ).toEqual(first);
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
    }
  });

  it('maps every entity column to the migrated database', async () => {
    for (const entity of database.entityMetadatas) {
      const rows: { column_name: string }[] = await database.query(
        'SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2',
        ['public', entity.tableName],
      );
      expect(
        new Set(entity.columns.map((column) => column.databaseName)),
      ).toEqual(new Set(rows.map((column) => column.column_name)));
    }
  });

  it('requires active products to move before deleting a category', async () => {
    await expect(
      database.query(
        "UPDATE categories SET deleted_at = now() WHERE id = '20000000-0000-4000-8000-000000000001'",
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('preserves item snapshots when a product is soft deleted', async () => {
    await database.query(`INSERT INTO order_items (shop_id,order_id,product_id,name,unit_price_minor,quantity,prep_time_minutes,line_total_minor)
      VALUES ('10000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','Original burger',100,1,10,100)`);
    await database.query(
      "UPDATE products SET deleted_at = now() WHERE id = '30000000-0000-4000-8000-000000000001'",
    );
    expect(
      await database.query(
        "SELECT name FROM order_items WHERE order_id = '50000000-0000-4000-8000-000000000001'",
      ),
    ).toEqual([{ name: 'Original burger' }]);
  });

  it.each([
    [
      "INSERT INTO shops (slug,name,owner_name) VALUES ('constraint-a','A','A')",
    ],
    [
      "INSERT INTO users (email,password_hash,role) VALUES ('duplicate@fixture.invalid','disabled','super_admin'),('duplicate@fixture.invalid','disabled','super_admin')",
    ],
    [
      "INSERT INTO shops (slug,name,owner_name,custom_domain) VALUES ('domain-one','A','A','shop.fixture.invalid'),('domain-two','A','A','shop.fixture.invalid')",
    ],
    [
      "INSERT INTO categories (shop_id,name) VALUES ('10000000-0000-4000-8000-000000000001','menu')",
    ],
    [
      "INSERT INTO platform_settings (default_suspension_mode) VALUES ('offline'),('offline')",
    ],
    [
      "INSERT INTO orders (shop_id,order_number,customer_name,customer_phone,payment_method,subtotal_minor,total_minor,estimated_minutes_auto,estimated_minutes_effective) VALUES ('10000000-0000-4000-8000-000000000001','FIRST','A','+12025550100','cod',100,100,10,10)",
    ],
    [
      "INSERT INTO product_images (shop_id,product_id,file_path,position) VALUES ('10000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','one.png',0),('10000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','two.png',0)",
    ],
  ])('rejects duplicate unique values through %s', async (sql) => {
    await expect(database.query(sql)).rejects.toMatchObject({ code: '23505' });
  });

  it.each([
    [
      "INSERT INTO product_images (shop_id,product_id,file_path,position,is_main) VALUES ('10000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','one.png',1,true),('10000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','two.png',2,true)",
    ],
    [
      'INSERT INTO blocked_numbers (shop_id,phone_e164,reason,blocked_by_user_id) SELECT shop_id,phone_e164,reason,blocked_by_user_id FROM blocked_numbers',
    ],
    [
      "INSERT INTO receipts (shop_id,order_id,file_path,share_token_hash,expires_at,order_revision) VALUES ('10000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000001','a.pdf','one',now(),1),('10000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000001','b.pdf','two',now(),1)",
    ],
    [
      "INSERT INTO receipts (shop_id,order_id,file_path,share_token_hash,expires_at,order_revision) VALUES ('10000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000001','a.pdf','same',now(),1),('10000000-0000-4000-8000-000000000002','50000000-0000-4000-8000-000000000002','b.pdf','same',now(),1)",
    ],
  ])('enforces the remaining unique constraint through %s', async (sql) => {
    await expect(database.query(sql)).rejects.toMatchObject({ code: '23505' });
  });

  it('rejects a category owned by another shop', async () => {
    await expect(
      database.query(
        "INSERT INTO products (shop_id,category_id,name,price_minor,prep_time_minutes) VALUES ('10000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000001','Burger',100,10)",
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('enforces tenant references on checkout uploads and idempotency orders', async () => {
    await expect(
      database.query(
        "INSERT INTO checkout_uploads (shop_id,customer_id,phone_e164,file_path,expires_at) VALUES ('10000000-0000-4000-8000-000000000002','40000000-0000-4000-8000-000000000001','+12025550100','private/wrong.png',now()+interval '1 hour')",
      ),
    ).rejects.toMatchObject({ code: '23503' });
    await expect(
      database.query(
        "INSERT INTO checkout_uploads (shop_id,order_id,phone_e164,file_path,status,claimed_at,expires_at) VALUES ('10000000-0000-4000-8000-000000000002','50000000-0000-4000-8000-000000000001','+12025550100','private/wrong.png','claimed',now(),now()+interval '1 hour')",
      ),
    ).rejects.toMatchObject({ code: '23503' });
    await expect(
      database.query(
        "INSERT INTO idempotency_records (shop_id,key_hash,request_fingerprint,order_id,result_ciphertext,expires_at) VALUES ('10000000-0000-4000-8000-000000000002','key','fingerprint','50000000-0000-4000-8000-000000000001','ciphertext',now()+interval '1 hour')",
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('enforces one idempotency key per shop', async () => {
    await database.query(
      "INSERT INTO idempotency_records (shop_id,key_hash,request_fingerprint,expires_at) VALUES ('10000000-0000-4000-8000-000000000001','same-key','one',now()+interval '1 hour')",
    );
    await expect(
      database.query(
        "INSERT INTO idempotency_records (shop_id,key_hash,request_fingerprint,expires_at) VALUES ('10000000-0000-4000-8000-000000000001','same-key','two',now()+interval '1 hour')",
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('requires a shopkeeper to belong to a shop', async () => {
    await expect(
      database.query(
        "INSERT INTO users (email,password_hash,role) VALUES ('test@fixture.invalid','disabled','shopkeeper')",
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('retains phone uniqueness after soft deletion', async () => {
    await database.query(
      "INSERT INTO customers (shop_id,name,phone_e164,deleted_at) VALUES ('10000000-0000-4000-8000-000000000001','Deleted','+12025550101',now())",
    );
    await expect(
      database.query(
        "INSERT INTO customers (shop_id,name,phone_e164) VALUES ('10000000-0000-4000-8000-000000000001','Replacement','+12025550101')",
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });
});

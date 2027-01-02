import type { MigrationInterface, QueryRunner } from 'typeorm';

export class StaffDefaultRoles1765800047000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE FUNCTION ensure_shop_staff_roles(target_shop_id uuid)
      RETURNS void LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO staff_roles (shop_id, role_key, name, permissions, is_predefined)
        VALUES
          (target_shop_id, 'manager', 'Manager', ARRAY['orders.read','orders.manage','pos.use','payments.collect','discount.apply','kitchen.view','kitchen.update','inventory.view','register.use','khata.read','khata.manage','expenses.submit','attendance.self','leave.apply'], true),
          (target_shop_id, 'cashier', 'Cashier', ARRAY['orders.read','pos.use','payments.collect','discount.apply','register.use','khata.read','expenses.submit','attendance.self','leave.apply'], true),
          (target_shop_id, 'waiter', 'Waiter', ARRAY['tables.view','tables.manage','orders.create','payments.collect','register.use','attendance.self','leave.apply'], true),
          (target_shop_id, 'kitchen', 'Kitchen', ARRAY['kitchen.view','kitchen.update','attendance.self','leave.apply'], true)
        ON CONFLICT (shop_id, role_key) DO NOTHING;
      END;
      $$;

      CREATE FUNCTION seed_new_shop_staff_roles()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM ensure_shop_staff_roles(NEW.id);
        RETURN NEW;
      END;
      $$;

      CREATE TRIGGER shops_seed_staff_roles
        AFTER INSERT ON shops
        FOR EACH ROW EXECUTE FUNCTION seed_new_shop_staff_roles();

      SELECT ensure_shop_staff_roles(id) FROM shops;
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DROP TRIGGER IF EXISTS shops_seed_staff_roles ON shops;
      DROP FUNCTION IF EXISTS seed_new_shop_staff_roles();
      DROP FUNCTION IF EXISTS ensure_shop_staff_roles(uuid);
    `);
  }
}

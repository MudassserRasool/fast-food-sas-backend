import { MigrationInterface, QueryRunner } from 'typeorm';

export class ShopFeatureControls1765800014000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE shop_models (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        key text NOT NULL UNIQUE,
        name text NOT NULL,
        description text,
        features jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      ALTER TABLE shops
        ADD COLUMN business_model_id uuid NULL
        REFERENCES shop_models(id) ON DELETE SET NULL;
      CREATE INDEX shops_business_model ON shops (business_model_id)
        WHERE business_model_id IS NOT NULL;

      CREATE TABLE shop_feature_overrides (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
        feature_key text NOT NULL CHECK (feature_key IN (
          'onlineOrders', 'pos', 'inventory', 'kitchenDisplay', 'kitchenTickets',
          'customerKhata', 'supplierKhata', 'expenses', 'cashReconciliation',
          'reports', 'staffAttendance'
        )),
        enabled boolean NOT NULL,
        updated_by uuid NOT NULL REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (shop_id, feature_key)
      );
      CREATE INDEX shop_feature_overrides_shop ON shop_feature_overrides (shop_id);

      INSERT INTO shop_models (key, name, description, features) VALUES
        ('fast_food', 'Fast Food', 'Fast food shop launch defaults', '{
          "onlineOrders": true, "pos": true, "inventory": true,
          "kitchenDisplay": true, "kitchenTickets": true,
          "customerKhata": false, "supplierKhata": true,
          "expenses": true, "cashReconciliation": true,
          "reports": true, "staffAttendance": true
        }'::jsonb),
        ('kiryana', 'Kiryana', 'Kiryana shop launch defaults', '{
          "onlineOrders": true, "pos": true, "inventory": true,
          "kitchenDisplay": false, "kitchenTickets": false,
          "customerKhata": true, "supplierKhata": true,
          "expenses": true, "cashReconciliation": true,
          "reports": true, "staffAttendance": true
        }'::jsonb);
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TABLE shop_feature_overrides;
      DROP INDEX shops_business_model;
      ALTER TABLE shops DROP COLUMN business_model_id;
      DROP TABLE shop_models;
    `);
  }
}

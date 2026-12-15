import type { MigrationInterface, QueryRunner } from 'typeorm';

const identity = 'id uuid PRIMARY KEY DEFAULT gen_random_uuid()';
const timestamps =
  'created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()';
const shop = 'shop_id uuid NOT NULL REFERENCES shops(id)';

export class CoreSchema1765800001000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE tones (${identity}, name text NOT NULL, file_path text NOT NULL, ${timestamps});
      CREATE TABLE shops (
        ${identity}, slug text NOT NULL UNIQUE, name text NOT NULL, owner_name text NOT NULL,
        phone text, whatsapp_number text, email text, address text, logo_path text, accent_color text,
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','suspended')),
        suspension_reason text, suspended_at timestamptz,
        suspension_mode_override text CHECK (suspension_mode_override IN ('block_checkout','hide_products','offline')),
        otp_method text NOT NULL DEFAULT 'manual' CHECK (otp_method IN ('sms','manual')),
        custom_domain text UNIQUE CHECK (custom_domain = lower(btrim(custom_domain))),
        domain_status text NOT NULL DEFAULT 'not_set' CHECK (domain_status IN ('not_set','pending','connected')),
        notification_tone_id uuid REFERENCES tones(id), payment_instructions text,
        deleted_at timestamptz, ${timestamps}
      );
      CREATE TABLE platform_settings (
        ${identity}, singleton boolean NOT NULL DEFAULT true UNIQUE CHECK (singleton),
        default_suspension_mode text NOT NULL CHECK (default_suspension_mode IN ('block_checkout','hide_products','offline')),
        twilio_ready boolean NOT NULL DEFAULT false, ${timestamps}
      );
      CREATE TABLE users (
        ${identity}, email text NOT NULL UNIQUE CHECK (email = lower(btrim(email))), password_hash text NOT NULL,
        role text NOT NULL CHECK (role IN ('super_admin','shopkeeper')),
        shop_id uuid REFERENCES shops(id),
        status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
        last_login_at timestamptz, ${timestamps},
        CHECK ((role = 'shopkeeper' AND shop_id IS NOT NULL) OR (role = 'super_admin' AND shop_id IS NULL))
      );
      CREATE TABLE customers (
        ${identity}, ${shop}, name text NOT NULL, phone_e164 text NOT NULL, deleted_at timestamptz,
        ${timestamps}, UNIQUE (shop_id, phone_e164), UNIQUE (id, shop_id)
      );
      CREATE TABLE blocked_numbers (
        ${identity}, ${shop}, phone_e164 text NOT NULL, reason text NOT NULL CHECK (btrim(reason) <> ''),
        blocked_by_user_id uuid NOT NULL REFERENCES users(id), blocked_at timestamptz NOT NULL DEFAULT now(),
        ${timestamps}, UNIQUE (shop_id, phone_e164)
      );
      CREATE TABLE categories (
        ${identity}, ${shop}, name text NOT NULL, sort_order integer NOT NULL DEFAULT 0,
        deleted_at timestamptz, ${timestamps}, UNIQUE (id, shop_id)
      );
      CREATE UNIQUE INDEX categories_active_name ON categories (shop_id, lower(name)) WHERE deleted_at IS NULL;
      CREATE TABLE products (
        ${identity}, ${shop}, category_id uuid NOT NULL, name text NOT NULL, description text,
        price_minor integer NOT NULL CHECK (price_minor BETWEEN 0 AND 10000000),
        prep_time_minutes integer NOT NULL CHECK (prep_time_minutes >= 0), sort_order integer NOT NULL DEFAULT 0,
        is_out_of_stock boolean NOT NULL DEFAULT false, is_active boolean NOT NULL DEFAULT true,
        deleted_at timestamptz, ${timestamps}, UNIQUE (id, shop_id),
        FOREIGN KEY (category_id, shop_id) REFERENCES categories(id, shop_id)
      );
      CREATE TABLE product_images (
        ${identity}, ${shop}, product_id uuid NOT NULL, file_path text NOT NULL,
        position integer NOT NULL CHECK (position >= 0), is_main boolean NOT NULL DEFAULT false,
        ${timestamps}, UNIQUE (product_id, position),
        FOREIGN KEY (product_id, shop_id) REFERENCES products(id, shop_id)
      );
      CREATE UNIQUE INDEX product_images_one_main ON product_images (product_id) WHERE is_main;
      CREATE TABLE orders (
        ${identity}, ${shop}, order_number text NOT NULL, customer_id uuid,
        customer_name text NOT NULL, customer_phone text NOT NULL, address text, notes text,
        payment_method text NOT NULL CHECK (payment_method IN ('online','cod')),
        payment_status text NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid','awaiting_confirmation','confirmed','not_received')),
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','in_progress','done','rejected')),
        rejection_reason text, subtotal_minor integer NOT NULL CHECK (subtotal_minor >= 0),
        total_minor integer NOT NULL CHECK (total_minor >= 0),
        estimated_minutes_auto integer NOT NULL CHECK (estimated_minutes_auto >= 0),
        estimated_minutes_effective integer NOT NULL CHECK (estimated_minutes_effective >= 0),
        estimated_overridden boolean NOT NULL DEFAULT false, revision integer NOT NULL DEFAULT 1,
        accepted_at timestamptz, completed_at timestamptz, rejected_at timestamptz, ${timestamps},
        UNIQUE (shop_id, order_number), UNIQUE (id, shop_id),
        CHECK (status <> 'rejected' OR (rejection_reason IS NOT NULL AND btrim(rejection_reason) <> '')),
        FOREIGN KEY (customer_id, shop_id) REFERENCES customers(id, shop_id)
      );
      CREATE TABLE order_items (
        ${identity}, ${shop}, order_id uuid NOT NULL, product_id uuid, name text NOT NULL,
        unit_price_minor integer NOT NULL CHECK (unit_price_minor >= 0),
        quantity integer NOT NULL CHECK (quantity > 0),
        prep_time_minutes integer NOT NULL CHECK (prep_time_minutes >= 0),
        line_total_minor integer NOT NULL CHECK (line_total_minor >= 0), ${timestamps},
        FOREIGN KEY (order_id, shop_id) REFERENCES orders(id, shop_id),
        FOREIGN KEY (product_id, shop_id) REFERENCES products(id, shop_id)
      );
      CREATE TABLE receipts (
        ${identity}, ${shop}, order_id uuid NOT NULL UNIQUE, file_path text NOT NULL,
        share_token_hash text NOT NULL UNIQUE, expires_at timestamptz NOT NULL, revoked_at timestamptz,
        order_revision integer NOT NULL, generated_at timestamptz NOT NULL DEFAULT now(), ${timestamps},
        FOREIGN KEY (order_id, shop_id) REFERENCES orders(id, shop_id)
      );
      CREATE TABLE audit_logs (
        ${identity}, shop_id uuid REFERENCES shops(id), actor_type text NOT NULL, actor_id uuid,
        action text NOT NULL, entity_type text NOT NULL, entity_id uuid NOT NULL,
        before jsonb, after jsonb, ${timestamps}
      );
      CREATE FUNCTION guard_category_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL AND EXISTS (
          SELECT 1 FROM products WHERE category_id = OLD.id AND shop_id = OLD.shop_id
            AND deleted_at IS NULL AND is_active
        ) THEN
          RAISE EXCEPTION 'Move active products before deleting the category' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER category_deletion BEFORE UPDATE OF deleted_at ON categories
        FOR EACH ROW EXECUTE FUNCTION guard_category_deletion();
      CREATE INDEX users_shop ON users (shop_id);
      CREATE INDEX products_shop_category ON products (shop_id, category_id);
      CREATE INDEX order_items_order ON order_items (shop_id, order_id);
      CREATE INDEX orders_customer ON orders (shop_id, customer_id, created_at);
      CREATE INDEX orders_completed ON orders (shop_id, completed_at) WHERE status = 'done';
      CREATE INDEX audit_logs_shop_entity ON audit_logs (shop_id, entity_type, entity_id, created_at);
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DROP FUNCTION guard_category_deletion() CASCADE;
      DROP TABLE audit_logs, receipts, order_items, orders, product_images, products,
        categories, blocked_numbers, customers, users, platform_settings, shops, tones
    `);
  }
}

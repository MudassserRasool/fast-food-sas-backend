import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Staff1765800019000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE staff_accounts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
        username text NOT NULL,
        display_name text NOT NULL,
        password_hash text NOT NULL,
        status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
        must_change_password boolean NOT NULL DEFAULT true,
        location_exempt boolean NOT NULL DEFAULT false,
        created_by uuid NOT NULL REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (shop_id, username),
        UNIQUE (id, shop_id)
      );
      CREATE INDEX staff_accounts_shop_status ON staff_accounts (shop_id, status, display_name);

      CREATE TABLE staff_roles (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
        role_key text NOT NULL,
        name text NOT NULL,
        permissions text[] NOT NULL DEFAULT '{}',
        is_predefined boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (shop_id, role_key),
        UNIQUE (id, shop_id)
      );

      INSERT INTO staff_roles (shop_id, role_key, name, permissions, is_predefined)
      SELECT s.id, r.role_key, r.name, r.permissions, true
      FROM shops s CROSS JOIN (VALUES
        ('manager', 'Manager', ARRAY['orders.read','orders.manage','pos.use','payments.collect','discount.apply','kitchen.view','kitchen.update','inventory.view','register.use','khata.read','khata.manage','expenses.submit','attendance.self','leave.apply']::text[]),
        ('cashier', 'Cashier', ARRAY['orders.read','pos.use','payments.collect','discount.apply','register.use','khata.read','expenses.submit','attendance.self','leave.apply']::text[]),
        ('waiter', 'Waiter', ARRAY['tables.view','tables.manage','orders.create','payments.collect','register.use','attendance.self','leave.apply']::text[]),
        ('kitchen', 'Kitchen', ARRAY['kitchen.view','kitchen.update','attendance.self','leave.apply']::text[])
      ) AS r(role_key, name, permissions)
      ON CONFLICT (shop_id, role_key) DO NOTHING;

      CREATE TABLE staff_account_roles (
        staff_id uuid NOT NULL,
        shop_id uuid NOT NULL,
        role_id uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (staff_id, role_id),
        FOREIGN KEY (staff_id, shop_id) REFERENCES staff_accounts(id, shop_id) ON DELETE CASCADE,
        FOREIGN KEY (role_id, shop_id) REFERENCES staff_roles(id, shop_id) ON DELETE CASCADE
      );
      CREATE INDEX staff_account_roles_shop ON staff_account_roles (shop_id, role_id);

      CREATE TABLE staff_permission_overrides (
        staff_id uuid NOT NULL,
        shop_id uuid NOT NULL,
        permission text NOT NULL,
        effect text NOT NULL CHECK (effect IN ('allow', 'deny')),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (staff_id, permission),
        FOREIGN KEY (staff_id, shop_id) REFERENCES staff_accounts(id, shop_id) ON DELETE CASCADE
      );

      CREATE TABLE staff_sessions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        staff_id uuid NOT NULL,
        shop_id uuid NOT NULL,
        expires_at timestamptz NOT NULL,
        revoked_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY (staff_id, shop_id) REFERENCES staff_accounts(id, shop_id) ON DELETE CASCADE
      );
      CREATE INDEX staff_sessions_account ON staff_sessions (staff_id, shop_id, expires_at)
        WHERE revoked_at IS NULL;

      CREATE TABLE staff_schedules (
        staff_id uuid PRIMARY KEY,
        shop_id uuid NOT NULL,
        schedule_type text NOT NULL CHECK (schedule_type IN ('fixed', 'monthly_target', 'flexible')),
        monthly_target_minutes integer NOT NULL DEFAULT 0 CHECK (monthly_target_minutes >= 0),
        daily_fallback_minutes integer NOT NULL DEFAULT 0 CHECK (daily_fallback_minutes >= 0),
        start_minute integer CHECK (start_minute BETWEEN 0 AND 1439),
        end_minute integer CHECK (end_minute BETWEEN 0 AND 1439),
        work_days smallint[] NOT NULL DEFAULT ARRAY[1,2,3,4,5,6]::smallint[],
        break_rules jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(break_rules) = 'array'),
        updated_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY (staff_id, shop_id) REFERENCES staff_accounts(id, shop_id) ON DELETE CASCADE
      );

      CREATE TABLE staff_attendance_locations (
        shop_id uuid PRIMARY KEY REFERENCES shops(id) ON DELETE CASCADE,
        center_latitude double precision NOT NULL CHECK (center_latitude BETWEEN -90 AND 90),
        center_longitude double precision NOT NULL CHECK (center_longitude BETWEEN -180 AND 180),
        radius_meters integer NOT NULL CHECK (radius_meters BETWEEN 10 AND 50000),
        updated_by uuid NOT NULL REFERENCES users(id),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE staff_attendance_punches (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        staff_id uuid NOT NULL,
        shop_id uuid NOT NULL,
        punch_type text NOT NULL CHECK (punch_type IN ('clock_in', 'clock_out')),
        occurred_at timestamptz NOT NULL,
        recorded_at timestamptz NOT NULL DEFAULT now(),
        latitude double precision,
        longitude double precision,
        distance_meters integer,
        source text NOT NULL CHECK (source IN ('staff', 'owner_correction')),
        verification_method text NOT NULL CHECK (verification_method IN ('gps', 'exempt', 'owner_correction')),
        correction_id uuid,
        FOREIGN KEY (staff_id, shop_id) REFERENCES staff_accounts(id, shop_id) ON DELETE CASCADE
      );
      CREATE INDEX staff_punches_shop_time ON staff_attendance_punches (shop_id, occurred_at);
      CREATE INDEX staff_punches_staff_time ON staff_attendance_punches (staff_id, shop_id, occurred_at);

      CREATE TABLE staff_attendance_corrections (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        staff_id uuid NOT NULL,
        shop_id uuid NOT NULL,
        punch_type text NOT NULL CHECK (punch_type IN ('clock_in', 'clock_out')),
        attempted_at timestamptz NOT NULL,
        latitude double precision,
        longitude double precision,
        reason text NOT NULL,
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
        reviewed_by uuid REFERENCES users(id),
        reviewed_at timestamptz,
        decision_note text,
        resolved_punch_id uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY (staff_id, shop_id) REFERENCES staff_accounts(id, shop_id) ON DELETE CASCADE
      );
      CREATE INDEX staff_corrections_shop_status ON staff_attendance_corrections (shop_id, status, created_at);

      CREATE TABLE staff_break_entries (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        staff_id uuid NOT NULL,
        shop_id uuid NOT NULL,
        break_key text NOT NULL,
        break_name text NOT NULL,
        started_at timestamptz NOT NULL,
        ended_at timestamptz,
        total_minutes integer CHECK (total_minutes BETWEEN 1 AND 1440),
        paid_minutes integer CHECK (paid_minutes >= 0),
        unpaid_minutes integer CHECK (unpaid_minutes >= 0),
        status text NOT NULL CHECK (status IN ('in_progress', 'accepted', 'review', 'approved', 'rejected')),
        reviewed_by uuid REFERENCES users(id),
        reviewed_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        CHECK ((status = 'in_progress' AND ended_at IS NULL AND total_minutes IS NULL AND paid_minutes IS NULL AND unpaid_minutes IS NULL)
          OR (status <> 'in_progress' AND ended_at > started_at AND total_minutes IS NOT NULL AND paid_minutes + unpaid_minutes = total_minutes)),
        FOREIGN KEY (staff_id, shop_id) REFERENCES staff_accounts(id, shop_id) ON DELETE CASCADE
      );
      CREATE INDEX staff_breaks_staff_time ON staff_break_entries (staff_id, shop_id, started_at);
      CREATE INDEX staff_breaks_shop_status ON staff_break_entries (shop_id, status, started_at);

      CREATE TABLE staff_leave_types (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
        name text NOT NULL,
        period text NOT NULL CHECK (period IN ('monthly', 'annual')),
        allowance_minutes integer NOT NULL CHECK (allowance_minutes >= 0),
        carry_forward_minutes integer NOT NULL DEFAULT 0 CHECK (carry_forward_minutes >= 0),
        credit_scheduled_hours boolean NOT NULL DEFAULT true,
        active boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (shop_id, name),
        UNIQUE (id, shop_id)
      );
      CREATE TABLE staff_leave_allowances (
        staff_id uuid NOT NULL,
        shop_id uuid NOT NULL,
        leave_type_id uuid NOT NULL,
        allowance_override_minutes integer CHECK (allowance_override_minutes >= 0),
        carry_forward_override_minutes integer CHECK (carry_forward_override_minutes >= 0),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (staff_id, leave_type_id),
        FOREIGN KEY (staff_id, shop_id) REFERENCES staff_accounts(id, shop_id) ON DELETE CASCADE,
        FOREIGN KEY (leave_type_id, shop_id) REFERENCES staff_leave_types(id, shop_id) ON DELETE CASCADE
      );
      CREATE TABLE staff_leave_requests (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        staff_id uuid NOT NULL,
        shop_id uuid NOT NULL,
        leave_type_id uuid NOT NULL,
        start_date date NOT NULL,
        end_date date NOT NULL,
        requested_minutes integer NOT NULL CHECK (requested_minutes > 0),
        scheduled_minutes integer NOT NULL CHECK (scheduled_minutes >= 0),
        paid_minutes integer NOT NULL DEFAULT 0 CHECK (paid_minutes >= 0),
        unpaid_minutes integer NOT NULL DEFAULT 0 CHECK (unpaid_minutes >= 0),
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
        extra_paid_exception boolean NOT NULL DEFAULT false,
        reviewed_by uuid REFERENCES users(id),
        reviewed_at timestamptz,
        decision_note text,
        created_at timestamptz NOT NULL DEFAULT now(),
        CHECK (end_date >= start_date),
        CHECK (paid_minutes + unpaid_minutes <= requested_minutes),
        FOREIGN KEY (staff_id, shop_id) REFERENCES staff_accounts(id, shop_id) ON DELETE CASCADE,
        FOREIGN KEY (leave_type_id, shop_id) REFERENCES staff_leave_types(id, shop_id) ON DELETE RESTRICT
      );
      CREATE INDEX staff_leave_requests_shop_status ON staff_leave_requests (shop_id, status, start_date);
      CREATE INDEX staff_leave_requests_staff_period ON staff_leave_requests (staff_id, leave_type_id, start_date, status);

      CREATE TABLE staff_review_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
        actor_user_id uuid NOT NULL REFERENCES users(id),
        entity_type text NOT NULL,
        entity_id uuid NOT NULL,
        action text NOT NULL,
        before_state jsonb,
        after_state jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX staff_review_events_entity ON staff_review_events (shop_id, entity_type, entity_id, created_at);
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TABLE staff_review_events;
      DROP TABLE staff_leave_requests;
      DROP TABLE staff_leave_allowances;
      DROP TABLE staff_leave_types;
      DROP TABLE staff_break_entries;
      DROP TABLE staff_attendance_corrections;
      DROP TABLE staff_attendance_punches;
      DROP TABLE staff_attendance_locations;
      DROP TABLE staff_schedules;
      DROP TABLE staff_sessions;
      DROP TABLE staff_permission_overrides;
      DROP TABLE staff_account_roles;
      DROP TABLE staff_roles;
      DROP TABLE staff_accounts;
    `);
  }
}

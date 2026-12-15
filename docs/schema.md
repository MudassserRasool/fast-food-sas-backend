# Phase 1 schema contract

All tables use UUID primary keys and UTC creation and update timestamps. Tenant-scoped foreign keys include the shop ID. Money is in PKR minor units.

| Table | Fields and constraints |
| --- | --- |
| `users` | id, email (unique, lowercased), password_hash, role (super_admin or shopkeeper), shop_id, status (active or disabled), last_login_at. Check: shopkeeper requires shop_id, super_admin requires no shop_id. |
| `shops` | id, slug (unique), name, owner_name, phone, whatsapp_number, email, address, logo_path, accent_color, status (pending, approved, suspended), suspension_reason, suspended_at, suspension_mode_override (nullable), otp_method (sms or manual), custom_domain (unique, normalized, nullable), domain_status (not_set, pending, connected), notification_tone_id, payment_instructions, deleted_at |
| `platform_settings` | single row (enforced): default_suspension_mode, twilio_ready, updated_at |
| `tones` | id, name, file_path |
| `customers` | id, shop_id, name, phone_e164, deleted_at. Unique (shop_id, phone_e164) including soft-deleted rows. Unique (id, shop_id) for composite references. |
| `blocked_numbers` | id, shop_id, phone_e164, reason (nonblank), blocked_by_user_id, blocked_at. Unique (shop_id, phone_e164). |
| `categories` | id, shop_id, name, sort_order, deleted_at. Unique name per shop among active rows. Unique (id, shop_id). |
| `products` | id, shop_id, category_id (composite reference with shop_id), name, description, price_minor, prep_time_minutes, sort_order, is_out_of_stock, is_active, deleted_at. Unique (id, shop_id). |
| `product_images` | id, product_id and shop_id (composite reference), file_path, position, is_main |
| `orders` | id, shop_id, order_number (unique with shop_id), customer_id (nullable, composite reference, the account owner), customer_name and customer_phone snapshots, address, notes, payment_method (online or cod), payment_status, status, rejection_reason, subtotal_minor, total_minor, estimated_minutes_auto, estimated_minutes_effective, estimated_overridden, revision, accepted_at, completed_at, rejected_at. Checks: rejection_reason nonblank when rejected, nonnegative amounts. |
| `order_items` | id, order_id and shop_id (composite reference), product_id (nullable, kept when the product is deleted), name, unit_price_minor, quantity (positive), prep_time_minutes snapshots, line_total_minor |
| `receipts` | id, order_id (unique, one current receipt), shop_id (composite reference), file_path, share_token_hash, expires_at, revoked_at, order_revision, generated_at |
| `audit_logs` | id, shop_id (nullable), actor_type, actor_id, action, entity_type, entity_id, before and after (jsonb), created_at |

Tables added in later phases: refresh sessions and password resets (Phase 2), import batches (Phase 5), customer sessions and OTP requests (Phase 6), checkout uploads, per-shop order counters and idempotency records (Phase 7).
Rules
• Tenant keys: every owning relation (order item to order and product, product image to product, product to category, order to customer, receipt to order) carries the shop and is enforced by composite foreign keys.
• Deletion and restore: soft delete only on the four listed tables. Order snapshots stay readable after catalog deletion. A deleted category must not keep active products visible: deleting a category with active products is rejected until they are moved. Restoring a customer requires verified phone ownership. Restoring a product or category follows the storefront rules in section 6.
• Limits (configurable defaults): unit price up to 100,000 PKR, quantity up to 99 per line, up to 50 lines per order, accepted order total up to 10,000,000 PKR. Test the largest allowed checkout and a rejection beyond it. CSV decimal strings convert directly to minor units without floating point.
• Seed: fixture-only identities with deterministic IDs, no dependence on later infrastructure.
Tests: integration tests for every unique and composite constraint (cross-shop relations must fail at the database boundary), the user shop check, soft-delete behavior, migration up, down and re-up, and seed run twice with stable row counts.
Acceptance: migrations run on an empty database, Phase 1 rolls back and reapplies, seeding twice gives stable counts, and cross-shop relations are rejected by the database.

## Administrator provisioning

Run migrations first. Set DATABASE_URL, ADMIN_EMAIL and ADMIN_PASSWORD in the command environment, then run `pnpm admin:provision`. Passwords require at least 12 characters and are hashed with bcrypt cost 12. The command creates an active super admin and fails on an existing email. Fixture seeding creates disabled identities and is restricted to food_dev and food_test databases.

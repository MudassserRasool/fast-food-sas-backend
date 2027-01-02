# FoodSaaS API

| Endpoint                | Access | Result                                                                             |
| ----------------------- | ------ | ---------------------------------------------------------------------------------- |
| GET /api/v1/health      | Public | 200 with `{"success":true,"data":{"status":"ready"}}` when PostgreSQL is reachable |
| GET /api/v1/health/live | Public | 200 process liveness check, independent of PostgreSQL                              |
| GET /api/docs           | Public | Swagger UI                                                                         |
| GET /api/docs-json      | Public | OpenAPI JSON                                                                       |

When the database check fails, health returns 503 with `success: false`, `data: null` and an `error` containing `code: SERVICE_UNAVAILABLE`, a message and `requestId`. HTTP responses carry the same request ID in `X-Request-Id`.

## Frontend integration map

The frontend API clients and service adapters live under `frontend/lib/api/`. Shop-panel and staff operations use separate credentials and server-side tenant/permission checks. The tables below document backend route contracts; they do not claim that every browser workflow has passed end-to-end QA. Amounts in API writes are integer PKR minor units (`Minor`), even where the interface formats rupees.

| Frontend service area | Backend contract |
| --- | --- |
| Auth, customer sessions and profiles | `/auth/*`, `/staff-auth/*`, `/customers/me`, public shop OTP routes |
| Catalog, imports and online orders | `/products`, `/categories`, `/product-import`, `/menu/:slug`, `/public/shops/:slug/orders`, `/orders` |
| Shop operations | `/inventory/*`, `/pos/*`, `/shop/khata/*`, `/register*`, `/expenses/*`, `/shop/kitchen/*`, `/shop/tables/*`, `/shop/reports/daily` |
| Staff portal and owner controls | `/staff/*`, `/shop/staff/*`, `/operating-policy/:target`, `/shop-models`, `/shops/:shopId/features` |
| Shop/domain administration | `/shops/*`, `/shops/public/domain`, `/tones/*`, `/admin/settings`, dashboard routes |

`docs/openapi.json` is generated from the current Nest application with `pnpm openapi:export`; `pnpm openapi:validate` checks OpenAPI 3, local references, bearer security and liveness. Browser verification status is tracked separately in [shop-launch QA](../../docs/qa/shop-launch/).

## Hardening defaults

The API applies Helmet security headers and a global ceiling of 60 requests per IP per minute. CORS accepts exact origins in `CORS_ALLOWED_ORIGINS` plus HTTPS origins whose normalized host is a connected, non-deleted shop domain. The dynamic decision is cached for 30 seconds. Upload handlers enforce the per-operation limits documented with each endpoint. `/api/v1/health/live` is a process liveness probe and does not require a database connection; `/api/v1/health` is the database readiness check. Scheduled abandoned-upload cleanup runs hourly; OTP cleanup is scheduled by the OTP module. The optional daily out-of-stock reset is disabled unless `ENABLE_SCHEDULED_STOCK_RESET=true`.

The core tables and tenant composite keys are defined in `schema.md`. Prices and totals use integer PKR minor units. Each order preserves account ownership separately from the customer phone and name snapshots.

The Render deployment derives `PUBLIC_API_URL` from Render's generated service URL and appends `/api/v1` when constructing payment-proof links. Set `CORS_ALLOWED_ORIGINS` to the exact HTTPS origins serving the frontend; connected shop domains are allowed dynamically.

## Panel authentication

| Frontend operation      | Endpoint                                  | Access                    |
| ----------------------- | ----------------------------------------- | ------------------------- |
| adminLogin, shopLogin   | POST /api/v1/auth/login                   | Public email and password |
| Refresh                 | POST /api/v1/auth/refresh                 | Refresh token             |
| Logout                  | POST /api/v1/auth/logout                  | Panel bearer token        |
| Own shop profile        | GET, PATCH /api/v1/auth/shop/profile      | Shopkeeper                |
| Admin session           | GET /api/v1/auth/admin/session            | Super admin               |
| Request password reset  | POST /api/v1/auth/password-reset/request  | Public email              |
| Complete password reset | POST /api/v1/auth/password-reset/complete | Token and new password    |

Panel login returns accessToken, refreshToken, expiresIn and a public user profile. Access tokens expire after 15 minutes. New panel sessions expire 90 days after sign-in. Refresh tokens rotate within that fixed lifetime. Serialize refresh calls across tabs and requests. Refresh replay revokes the family. Logout revokes all sessions for the user. Profile writes accept only name. A request cannot override the authenticated shop through parameters, query or body fields.

Configure SMTP_URL, MAIL_FROM and PASSWORD_RESET_URL for password reset delivery. Reset tokens expire after 30 minutes and are consumed once. A password change revokes existing panel sessions.

## Storage and shop resolution

Set STORAGE_PATH to a persistent directory and FILE_SHARE_SECRET to a random value of at least 32 characters. Public catalog and private upload paths use separate directories. File access is routed through the feature owning the file. Signed share tokens authorize one path until expiry. Feature-specific ownership and revocation checks run before reads.

Public storefronts resolve by GET /api/v1/shops/public/:slug or GET /api/v1/shops/public/domain?hostname=shop.example.com. The hostname is an explicit lookup value and grants no panel access. Only connected normalized hostnames resolve. Connect DNS to the storefront deployment, provision TLS there, and pass the storefront hostname to the platform API. Configure the reverse proxy to replace forwarded headers from clients. Browser origins for connected shops are included in the dynamic origin allow-list in Phase 11.

A failed tone database insert removes its newly written file. Tone deletion changes database references before removing its file. A failed file removal can leave an orphan for the cleanup job, while database references continue to point to the replacement.

## Shop administration and tones

| Frontend operation                       | Endpoint                                          | Access                  |
| ---------------------------------------- | ------------------------------------------------- | ----------------------- |
| listShops                                | GET /api/v1/shops?page=1&limit=20&status=approved | Super admin             |
| getShopBySlug                            | GET /api/v1/shops/public/:slug                    | Public                  |
| getShop, own settings                    | GET /api/v1/shops/me                              | Shopkeeper              |
| updateShop                               | PATCH /api/v1/shops/:id or PATCH /api/v1/shops/me | Super admin or own shop |
| approveShop, suspendShop, reactivateShop | POST /api/v1/shops/:id/status                     | Super admin             |
| setOtpMethod, setSuspensionOverride      | PATCH /api/v1/shops/:id                           | Super admin             |
| List, retry or remove custom-domain records | `GET /api/v1/shops/:id/domains`, `POST /api/v1/shops/:id/domains/:domainId/retry`, `DELETE /api/v1/shops/:id/domains/:domainId` | Super admin |
| Resolve storefront host or certificate approval | GET /api/v1/shops/public/domain, GET /api/v1/shops/public/domain/certificate-approval | Public domain resolver |
| Read or upload shop logo                 | GET, POST /api/v1/shops/:id/logo                   | Public read; super admin write |
| Request panel reload                     | POST /api/v1/shops/:id/reload                      | Super admin             |
| getSettings, updateSettings              | GET, PATCH /api/v1/admin/settings                 | Super admin             |
| listTones                                | GET /api/v1/tones                                 | Panel users             |
| addTone                                  | POST /api/v1/tones with multipart name and file   | Super admin             |
| renameTone                               | PATCH /api/v1/tones/:id                           | Super admin             |
| deleteTone                               | DELETE /api/v1/tones/:id?replacementId=uuid       | Super admin             |
| Tone playback                            | GET /api/v1/tones/:id/audio                       | Public                  |

Status changes accept action (approve, suspend or reactivate) and reason for suspension. Suspension revokes existing shopkeeper sessions in the same transaction as the shop change and audit entry. A connected domain can be assigned only after a hostname is set. Shopkeeper profile updates omit admin-controlled domain, OTP and suspension fields.

List results contain data and pagination metadata within the JSON result. Tone uploads allow WAV or MP3 with matching MIME and signature, up to 5 MB.

## Menu and images

| Frontend operation   | Endpoint                                                                   | Access                         |
| -------------------- | -------------------------------------------------------------------------- | ------------------------------ |
| listProducts         | GET /api/v1/products                                                       | Shopkeeper                     |
| getProduct           | GET /api/v1/products/:id                                                   | Shopkeeper                     |
| createProduct        | POST /api/v1/products                                                      | Shopkeeper                     |
| updateProduct        | PATCH /api/v1/products/:id                                                 | Shopkeeper                     |
| deleteProduct        | DELETE /api/v1/products/:id                                                | Shopkeeper                     |
| Category management  | GET, POST /api/v1/categories and GET, PATCH, DELETE /api/v1/categories/:id | Shopkeeper                     |
| Storefront products  | GET /api/v1/menu/:slug                                                     | Public under shop-state policy |
| Upload image         | POST /api/v1/products/:id/images with multipart file                       | Shopkeeper                     |
| Reorder and set main | PATCH /api/v1/products/:id/images with ids and mainId                      | Shopkeeper                     |
| Delete image         | DELETE /api/v1/products/:id/images/:imageId                                | Shopkeeper                     |

Product input uses categoryId, priceMinor and prepTimeMinutes. The frontend adapter converts major-unit numeric prices to integer PKR minor units. List filters accept page, limit, categoryId, search and sort (name, price or newest). Public menu responses include image IDs, ordering, main flag and URLs under /api/v1/menu/:slug/products/:productId/images/:imageId. These URLs enforce current shop state and return Cache-Control no-store.

PNG and JPEG uploads require matching MIME and signatures and permit at most 5 MB per image and five images per product. Files are stored under public/shopId/productId. A failed image record write removes the newly stored file. Deleting the main image selects the first remaining image as main. Reorder requests include every current image ID exactly once.

## Product import

Create a batch with POST /api/v1/product-import. Upload the CSV and ZIP separately to POST /api/v1/product-import/:id/files/csv and /files/zip using multipart file. POST /:id/validate returns per-row errors and missing-image warnings. POST /:id/commit imports eligible rows in one database transaction and returns imported and skipped rows. Repeat commit returns the stored result.

GET /api/v1/product-import/template downloads the exact CSV columns. GET /api/v1/product-import/prompt returns the menu conversion prompt. All import endpoints require a shopkeeper session and derive shop ownership from that session. Batches expire after one day. Replacing an upload invalidates validation. Validate again before commit if the source changes.

An explicit valid product ID updates that shop's product. Duplicate names are row errors. Missing images generate warnings while the product imports. Existing product images are retained, and adding images cannot exceed the five-image limit. Newly written files are removed when commit fails. CSV limits are 2 MB and 1000 rows. ZIP limits are 10 MB compressed, 50 MB decompressed and 5 MB per image.

## Customers, OTP and blocking

| Operation                              | Endpoint                                              | Access                                            |
| -------------------------------------- | ----------------------------------------------------- | ------------------------------------------------- |
| Request code                           | POST /api/v1/public/shops/:slug/otp/request           | Public: phone                                     |
| Verify code and start customer session | POST /api/v1/public/shops/:slug/otp/verify            | Public: phone, six-digit code, optional name      |
| Read own customer profile              | GET /api/v1/customers/me                              | Customer bearer token                             |
| Customer logout                        | POST /api/v1/customers/logout                         | Customer bearer token                             |
| List and search customers              | GET /api/v1/shop/customers?page=1&limit=20&search=ali | Own shopkeeper session                            |
| List pending manual codes              | GET /api/v1/shop/otp-requests?page=1&limit=20         | Own shopkeeper session                            |
| Reveal a manual code                   | GET /api/v1/shop/otp-requests/:requestId/reveal       | Own shopkeeper session                            |
| Block number                           | POST /api/v1/blocked-numbers                          | Own shopkeeper session; phone and required reason |
| List blocks                            | GET /api/v1/blocked-numbers?page=1&limit=20           | Own shopkeeper session                            |
| Unblock number                         | DELETE /api/v1/blocked-numbers/:phone                 | Own shopkeeper session                            |

Customer tokens have a separate `food-saas-customer` audience and a 24-hour lifetime. Customer rows and sessions are scoped to the issuing shop. Pending or suspended shops cannot issue codes. A blocked phone is rejected at request and verification with `CUSTOMER_BLOCKED` and the saved reason. Phase 7 also applies the block check to checkout.

Manual codes are six digits, expire after five minutes and permit five failed attempts. Ciphertext uses AES-256-GCM with the 32-byte `OTP_ENCRYPTION_KEY`; the code is erased on replacement, use, expiry or lockout. The list shows only pending request references and phone numbers; reveal returns the code only to the authenticated shopkeeper. SMS uses Twilio Verify configured with `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_VERIFY_SERVICE_SID`.

OTP limits are five requests per shop and phone per hour, twenty per IP per hour, and a 60-second resend cooldown. A new request invalidates any earlier pending request. Failed manual attempts are committed before returning an error; a fifth failure locks the request. SMS provider failures mark issuance failed, while verification timeouts restore the request for retry without counting an attempt. Expired ciphertext is cleared by the minute cleanup task. Store one stable encryption key in the secret manager; rotating it makes pending manual codes unreadable, so wait until all five-minute requests have expired before rotation.

## Orders and checkout

| Operation                   | Endpoint                                                                                                   | Access                                                        |
| --------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Upload online payment proof | `POST /api/v1/public/shops/:slug/payment-proofs` multipart (`file`, `phone`)                               | Guest or optional customer bearer                             |
| Create order                | `POST /api/v1/public/shops/:slug/orders`                                                                   | Guest or optional customer bearer; requires `Idempotency-Key` |
| Read guest order status     | `GET /api/v1/public/orders/:id/status` with `X-Guest-Order-Token`                                          | Guest credential                                              |
| Attach replacement proof    | `POST /api/v1/public/orders/:id/payment-proofs` with `uploadId` and guest token header, or customer bearer | Order owner                                                   |
| Read signed payment proof   | `GET /api/v1/public/payment-proofs/:token`                                                                 | Time-limited file token                                       |
| List and read orders        | `GET /api/v1/orders`, `GET /api/v1/orders/:id`                                                             | Own shopkeeper                                                |
| Change order status         | `PATCH /api/v1/orders/:id/status`                                                                          | Own shopkeeper                                                |
| Change payment status       | `PATCH /api/v1/orders/:id/payment`                                                                         | Own shopkeeper                                                |
| Override/reset estimate     | `PATCH /api/v1/orders/:id/estimate`, `POST /api/v1/orders/:id/estimate/reset`                              | Own shopkeeper                                                |
| Revoke guest access         | `POST /api/v1/orders/:id/guest-access/revoke`                                                              | Own shopkeeper                                                |
| Advance a takeaway pickup   | `PATCH /api/v1/orders/:id/pickup-status` with `{"pickupStatus":"ready"}` or `{"pickupStatus":"collected"}` | Own shopkeeper with order management permission               |
| Customer history            | `GET /api/v1/customers/me/orders?page=1&limit=20`                                                          | Customer bearer; account-owned orders only                    |

Checkout accepts only `items: [{ productId, quantity }]`, `paymentMethod` (`cod` or `online`), and optional guest `phone`, `name`, `address`, and `notes`. Product price, name, availability and prep time come from the shop's current catalog. Amounts are integer PKR minor units; the order estimate is the longest prep time among its lines. Guest retries with the same shop, key and normalized request return the same result, including the guest token. Reusing a key for a different request returns a conflict. The idempotency response is encrypted at rest using a required 32-byte `IDEMPOTENCY_ENCRYPTION_KEY`.

For online payment, upload a valid PNG or JPEG up to 5 MB first; the endpoint returns a one-use, 24-hour `uploadId`. Checkout claims that upload and returns `awaiting_confirmation`. A shopkeeper can confirm a payment or mark its proof `not_received`; a customer can attach a fresh proof only after that state. Proof URLs authorize one file and expire after 24 hours. The checkout response includes a prefilled WhatsApp URL after the order commits. `orders/:id/status` accepts `in_progress`, `done`, or `rejected`; rejection requires a nonblank `rejectionReason`. Estimates accept 1–1440 minutes; use the reset endpoint to restore the automatic value.

Checkout accepts optional `fulfillmentMode: "delivery" | "takeaway"`. Omitted mode means `delivery`; only Fast Food shops may choose takeaway. Takeaway orders clear the delivery address and expose `pickupToken`, `pickupBusinessDate`, and `pickupStatus` (null until acceptance). Acceptance creates an immutable per-shop token using the shop's Asia/Karachi business date and effective reporting cutoff. Pickup status starts at `waiting`, advances through `ready` to `collected`, and becomes `cancelled` if the accepted order is rejected. Pickup-status writes are tenant scoped and require order management permission.

Order list filters include status, paymentStatus, search, from and to. Date filters are interpreted on Asia/Karachi calendar days. List responses include `data` and pagination `meta`. The backend expects minor-unit prices; frontend helpers must convert display rupees into integer PKR minor units before product writes.

## Realtime updates

Connect a Socket.IO client to the `/realtime` namespace and pass the current bearer access token in the handshake `auth.token` field. Guests instead pass `auth.orderId` and `auth.guestOrderToken`. The server derives panel shop rooms from the active session and validates guest tokens against the referenced order. Authenticated customers may request an order room with `order.watch` for an order they own. Never choose a shop room from client input. Refresh the corresponding HTTP resource after every initial connection or reconnect.

The server emits `order.created`, `order.updated`, `order.payment_updated`, `otp.requested`, and `shop.state_changed` after successful persistence. Payloads include `shopId` and `toneId`; order events also include the order reference and relevant state/revision fields. OTP notifications expose only `requestId`, never a phone or code. Shop events reach that shop's panel and platform administrators. Order events reach that shop's panel and authorized order room. Logout, shop suspension, and credential revocation close affected sockets. A principal may hold at most five simultaneous sockets.

## Receipts

| Operation                | Endpoint                                     | Access               |
| ------------------------ | -------------------------------------------- | -------------------- |
| Generate current receipt | `POST /api/v1/orders/:id/receipt`            | Own shopkeeper       |
| Read receipt metadata    | `GET /api/v1/orders/:id/receipt`             | Own shopkeeper       |
| Regenerate latest PDF    | `POST /api/v1/orders/:id/receipt/regenerate` | Own shopkeeper       |
| Reissue share link       | `POST /api/v1/orders/:id/receipt/reissue`    | Own shopkeeper       |
| Revoke share link        | `DELETE /api/v1/orders/:id/receipt`          | Own shopkeeper       |
| Open or download PDF     | `GET /api/v1/public/receipts/:token`         | Active receipt token |

Receipts include shop details and logo when readable, order date and number, customer details, line items, totals, payment method and current payment/order status, estimate, and the order revision. PDF files are private. The database stores only a SHA-256 hash of a random share token. New links expire after 30 days. Regeneration preserves a still-valid link and expiry while rendering the latest revision; reissue rotates the link, and revoke invalidates it. The public route returns an inline PDF with no-store caching.

## Dashboard statistics

| Operation          | Endpoint                                                                                         | Access         |
| ------------------ | ------------------------------------------------------------------------------------------------ | -------------- |
| Platform dashboard | `GET /api/v1/admin/stats/dashboard?from=YYYY-MM-DD&to=YYYY-MM-DD`                                | Super admin    |
| Shop dashboard     | `GET /api/v1/shop/stats/dashboard?from=YYYY-MM-DD&to=YYYY-MM-DD&interval=hour` or `interval=day` | Own shopkeeper |

Dates are inclusive Asia/Karachi calendar days. If only one date is provided, it is used for both ends; if neither is provided, the dashboard uses today. The metric `completedOrderValueByCompletionTime` sums all completed order value, including unpaid completed orders, by `completed_at`. Rejected orders do not contribute. The platform dashboard returns shop status counts, order and active customer totals, completed value, daily order creation trends, and top shops. The shop dashboard returns today's order counts by status, date-filtered completed value, hourly or daily order creation trends, the ten newest orders, and top completed products.

## Tenant isolation regression coverage

The PostgreSQL-backed HTTP tenant regression seeds two shops and checks panel profile scoping, category and product listing and writes, image operations, import batch CSV/ZIP uploads, blocked numbers, customer lists, OTP session reveal and cross-shop slug denial, customer order history, shop order reads and transitions, receipt operations, and dashboard statistics. It verifies forged shop IDs are rejected, cross-shop customer checkout is denied, idempotent deletes do not mutate another shop's records, and shopkeepers cannot access platform-wide management routes. A separate suite runs eight independent guest checkouts concurrently with distinct idempotency keys and verifies unique order creation. Public slug/domain lookup, guest credentials, and customer account history are intentionally different grants and are exercised with their owning credentials. New tenant-scoped endpoints must add a corresponding wrong-shop regression case.

## Phase 12 · Shop models and feature access

| Operation                                      | Endpoint                                     | Access         |
| ---------------------------------------------- | -------------------------------------------- | -------------- |
| List business models and assignment counts     | `GET /api/v1/shop-models`                    | Super admin    |
| Create a business model                        | `POST /api/v1/shop-models`                   | Super admin    |
| Edit model defaults                            | `PATCH /api/v1/shop-models/:id`              | Super admin    |
| Read effective features for the signed-in shop | `GET /api/v1/shops/me/features`              | Own shopkeeper |
| Set or reset shop overrides                    | `PATCH /api/v1/shops/me/features`            | Own shopkeeper |
| Read another shop's effective features         | `GET /api/v1/shops/:shopId/features`         | Super admin    |
| Set or reset a shop's overrides                | `PATCH /api/v1/shops/:shopId/features`       | Super admin    |
| Assign or clear the business model             | `PATCH /api/v1/shops/:shopId/business-model` | Super admin    |

Model bodies use `{ key, name, description?, features }`; `features` is a boolean map over `onlineOrders`, `pos`, `inventory`, `kitchenDisplay`, `kitchenTickets`, `customerKhata`, `supplierKhata`, `expenses`, `cashReconciliation`, `reports`, and `staffAttendance`. Model edits affect assigned shops immediately where no shop override exists. An override body is `{ overrides: { featureKey: true | false | null } }`; `null` removes the override and resumes inheritance. The effective response includes `businessModelId`, `model`, `features`, `overrides`, and `sources` (`shop_override`, `business_model`, `legacy_default`, or `off`). The existing login payload is unchanged; panels fetch this resource after authentication.

The seeded Fast Food and Kiryana models both enable online orders, POS, inventory, supplier Khata, expenses, cash reconciliation, reports, and staff attendance. Fast Food enables kitchen display and tickets; Kiryana enables customer Khata. Existing shops without a model preserve online ordering and reporting; new POS and inventory access defaults off. Shopkeeper authentication continues to reject pending and suspended shops. When online orders are disabled, public menu and image routes, payment proof upload, and checkout are denied. Panel modules can use `FeatureGuard` with `@RequiresFeature(ShopFeature.inventory)` to enforce effective access on each request; super admins bypass the feature check.

Model changes, model assignment, and override changes are written to `audit_logs` with the actor and before/after values. Feature resolution reads persisted defaults and overrides on each request, so model changes propagate without a session refresh.

Operating policies use the same live model/shop inheritance model. Shopkeepers read and update their own policy with `GET/PATCH /api/v1/operating-policy/me`; super admins target `model.<uuid>` or `shop.<uuid>`. Shop policy fields may be set to `null` to resume model inheritance. Model fields cannot be null. `cutoff_minutes` is an integer from 0 through 1439; the effective report cutoff is `COALESCE(shops.cutoff_minutes, shop_models.cutoff_minutes, 0)`.

## Phase 13 · Inventory and suppliers

Inventory operations require a shopkeeper session and the `inventory` feature. Item configuration is scoped to an existing shop product. Movements are append-only ledger entries; the service rejects unavailable reservations and protects existing reservations from competing writes.

| Method and path | Purpose |
| --- | --- |
| `GET /api/v1/inventory/items` | List tracked items, pack sizes and recipe ingredients. |
| `PUT /api/v1/inventory/items/:productId` | Configure tracking, cost mode, minimum and POS/online eligibility. |
| `GET /api/v1/inventory/movements` | Read stock movement history. |
| `POST /api/v1/inventory/movements` | Receive, adjust, reserve/release, or write off tracked stock. |
| `GET /api/v1/suppliers` | List suppliers with signed balances. |
| `POST /api/v1/suppliers` | Create a supplier and optional opening balance. |
| `GET/PATCH /api/v1/suppliers/:supplierId` | Read supplier history or update profile details. |
| `POST /api/v1/suppliers/:supplierId/purchases` | Record a purchase and receive stock. |
| `POST /api/v1/supplier-purchases` | Record an unnamed cash purchase and receive stock. |
| `POST /api/v1/suppliers/:supplierId/payments` | Record and allocate a supplier payment. |
| `POST /api/v1/supplier-returns` | Open a supplier claim and quarantine returned stock. |
| `GET /api/v1/supplier-returns/:returnId` | Read claim quantities and settlements. |
| `POST /api/v1/supplier-returns/:returnId/handover` | Record physical supplier handover. |
| `POST /api/v1/supplier-returns/:returnId/replacements` | Receive approved replacement stock. |
| `POST /api/v1/supplier-returns/:returnId/settlements` | Record refund, credit, replacement, or rejected claim settlement. |

Supplier profiles and accounts require `supplierKhata`; purchase and return actions also require `inventory`. Stock and supplier ledger writes run in one shop-scoped transaction. Quantities use the item's smallest tracked unit; money values use integer paisa.

## Phase 14 · Counter sales, Khata, registers and service operations

### POS and customer Khata

POS routes require `pos` plus a shopkeeper session or an authorized staff session. Staff need `pos.use`, with `payments.collect` for checkout and `khata.manage` when charging a balance. Send either `customerId` for an online profile or `khataCustomerId` for a Khata profile. Set `applyAdvance` to false to skip the advance for one sale. Owners set `staffDiscountPercent` from 0 to 100. The default is zero. Combined item and bill discounts above that percentage require owner checkout.

Reuse the same `Idempotency-Key` on retries of a hold, checkout, exchange or return. Generate a new key for each distinct operation. Checkout snapshots prices, quantities and cost basis, revalidates stock, records tenders and creates the shared sale atomically. Held bills preserve snapshots and reservations; return and exchange routes update the original sale once. Use `Idempotency-Key` on sale, hold and checkout writes.

| Method and path | Purpose |
| --- | --- |
| `GET /api/v1/pos/items` | Search the counter catalog and current availability. |
| `GET/PATCH /api/v1/pos/settings` | Read or update POS settings. |
| `GET/POST /api/v1/pos/held-bills` | List or hold a bill. |
| `POST /api/v1/pos/held-bills/:saleId/resume` | Resume and revalidate a held bill. |
| `POST /api/v1/pos/held-bills/:saleId/checkout` | Complete a held checkout. |
| `DELETE /api/v1/pos/held-bills/:saleId` | Cancel a held bill and release its reservation. |
| `GET/POST /api/v1/pos/sales` | List completed sales or create an immediate counter sale. |
| `PATCH /api/v1/pos/sales/:saleId/pickup-status` | Advance a prepared Fast Food pickup from waiting to ready or collected. |
| `GET /api/v1/pos/sales/:saleId` | Read sale, tender and return snapshots. |
| `POST /api/v1/pos/sales/:saleId/returns` | Return sale lines, with explicit restock disposition. |
| `POST /api/v1/pos/sales/:saleId/exchanges` | Return original lines and create replacement lines atomically. |
| `POST /api/v1/pos/customers/:customerId/collections` | Collect against outstanding POS customer credit. |

Fast Food POS requests may omit `fulfillmentMode` (the backend canonicalizes this to `takeaway`) or specify `takeaway`. Counter delivery and pickup fulfillment for other business models are not supported. Tokens are allocated when immediate checkout completes, a held bill is checked out, or a running bill enters preparation. Online and POS takeaways share one daily per-shop sequence. Cancelling a prepared running bill changes its pickup status to `cancelled`; otherwise POS pickup status advances only from `waiting` to `ready`, then `collected`.

Customer Khata routes require the `customerKhata` feature. Opening balances, invoices, collections, returns, statements and merge requests use append-only ledger rows. Credit-limit exceptions are version-bound and single-use; collections and POS returns preserve invoice and source-line links.

| Method and path | Purpose |
| --- | --- |
| `GET/POST /api/v1/shop/khata/customers` | Search/list or create counter Khata profiles. |
| `GET/PATCH /api/v1/shop/khata/customers/:id` | Read or update a profile. |
| `POST /api/v1/shop/khata/customers/:id/opening-balance` | Record an opening debit or advance. |
| `POST /api/v1/shop/khata/customers/:id/link-online` | Link an online customer account. |
| `GET /api/v1/shop/khata/customers/:id/statement` | Read account ledger and invoices. |
| `GET /api/v1/shop/khata/invoices/:id` | Read invoice and allocations. |
| `POST /api/v1/shop/khata/collections` | Record collection and invoice allocation. |
| `POST /api/v1/shop/khata/invoices/:id/returns` | Record return details and disposition. |
| `POST /api/v1/shop/khata/credit-approvals` | Request a one-use over-limit approval. |
| `POST /api/v1/shop/khata/credit-approvals/:id/approve` / `reject` | Decide an approval request. |
| `POST /api/v1/shop/khata/customers/:id/merge-requests` | Request a customer-ledger merge. |
| `GET /api/v1/shop/khata/merge-requests` | List merge requests. |
| `POST /api/v1/shop/khata/merge-requests/:id/approve` / `reject` | Decide a merge request. |
| `GET /api/v1/shop/khata/reports/outstanding` | Read outstanding debt and advance totals. |

### Registers, cash and expenses

Register and expense routes are shop scoped and gated by the `cashReconciliation` and `expenses` features respectively. Cash movements are immutable and uniquely sourced. Opening float is represented in the shift opening amount and its `opening` movement is not counted twice. A handover records two independent physical counts without posting the same cash as another sale.

| Method and path | Purpose |
| --- | --- |
| `GET/POST /api/v1/registers` | List or create registers. |
| `PATCH /api/v1/registers/:registerId` | Rename or deactivate a register. |
| `POST /api/v1/registers/:registerId/shifts` | Open a cashier shift with counted opening cash. |
| `POST /api/v1/register-shifts/:shiftId/close` | Close and reconcile a drawer count. |
| `POST /api/v1/register-shifts/:shiftId/handover` | Record an outgoing cashier count. |
| `POST /api/v1/cash-handovers/:handoverId/receive` | Record an independent receiving count. |
| `GET /api/v1/register-shifts/:shiftId/movements` | Read shift movement ledger. |
| `GET /api/v1/register-reconciliation` | List unresolved and historical shift/handover differences. |
| `POST /api/v1/register-reconciliation/:entityId/review` | Resolve a reviewed cash difference. |
| `GET/POST /api/v1/expenses/categories` | List or create expense categories. |
| `PATCH /api/v1/expenses/categories/:categoryId` | Change category approval and funding rules. |
| `GET/POST /api/v1/expenses` | List or submit expenses. |
| `POST /api/v1/expenses/:expenseId/pay` | Pay an approved expense. |
| `POST /api/v1/expenses/:expenseId/review` | Approve, reject or resolve an expense. |
| `POST /api/v1/expenses/:expenseId/recover` | Record recovered cash against a rejected paid expense. |
| `POST /api/v1/expenses/:expenseId/attachments` | Upload a receipt attachment. |
| `GET /api/v1/expenses/:expenseId/attachments/:attachmentId` | Read an authorized receipt attachment. |

### Kitchen, dining tables and customer carts

Kitchen ticket queue/state actions require `kitchenDisplay`; print data requires `kitchenTickets`. Tables and waiter operations require `pos`. Staff actors additionally pass `OperationalGuard` permissions when the endpoint has a staff-action annotation.

| Method and path | Purpose |
| --- | --- |
| `GET/PATCH /api/v1/shop/kitchen/settings` | Read or update ticket and payment timing settings. |
| `GET /api/v1/shop/kitchen/tickets` | List tickets by state and source type. |
| `GET /api/v1/shop/kitchen/tickets/:ticketId` | Read a price-free ticket snapshot. |
| `PATCH /api/v1/shop/kitchen/tickets/:ticketId/state` | Advance or cancel a ticket. |
| `GET /api/v1/shop/kitchen/tickets/:ticketId/print` | Read price-free print data. |
| `GET/POST /api/v1/shop/tables` | List or create tables. |
| `GET/POST /api/v1/shop/tables/areas` | List or create dining areas. |
| `PATCH /api/v1/shop/tables/:tableId` and `/areas/:areaId` | Update table or area settings. |
| `POST /api/v1/shop/tables/:tableId/sessions` | Open a table session. |
| `GET /api/v1/shop/table-sessions/:sessionId` | Read table session and bill. |
| `POST /api/v1/shop/table-sessions/:sessionId/items` | Add a bill round. |
| `POST /api/v1/shop/table-sessions/:sessionId/items/:itemId/cancel` | Cancel an unpaid bill item. |
| `PATCH /api/v1/shop/table-sessions/:sessionId/waiter` | Assign or change the waiter. |
| `POST /api/v1/shop/table-sessions/:sessionId/assign-me` | Assign the signed-in waiter. |
| `POST /api/v1/shop/table-sessions/:sessionId/transfer` / `merge` | Transfer or merge unpaid sessions. |
| `GET /api/v1/shop/table-sessions/:sessionId/provisional-bill` | Build a provisional bill. |
| `POST /api/v1/shop/table-sessions/:sessionId/splits` | Create bill splits. |
| `POST /api/v1/shop/table-sessions/:sessionId/shares/:shareId/payments` | Submit a share payment. |
| `POST /api/v1/shop/table-sessions/:sessionId/shares/:shareId/payments/:paymentId/confirm` | Confirm an online/QR payment after checking proof. |
| `POST /api/v1/shop/table-sessions/:sessionId/request-bill` / `close` | Request final bill or close a fully settled session. |
| `GET /api/v1/shop/waiter/my-tables` / `history` | Read assigned tables or waiter history. |
| `GET/POST /api/v1/customers/me/cart` | Read or replace the authenticated customer's online cart. |

POS and table settlement use the shared sale and ledger records. Online/QR share confirmation is a manual proof-reviewed path; no payment gateway operation is implied.

## Phase 15 · Reporting

`GET /api/v1/shop/reports/daily?from=YYYY-MM-DD&to=YYYY-MM-DD` requires a shopkeeper session and the `reports` feature. Dates are inclusive Karachi business dates. The server uses `COALESCE(shops.cutoff_minutes, shop_models.cutoff_minutes, 0)` and reports the effective cutoff in the response. For the 04:00 boundary, events before 04:00 belong to the prior business date.

The response separates gross sales, return reversals and net sales; weighted and recipe cost; manual estimate; missing-cost revenue; signed additional COGS from `shortage_correction`; tracked/manual wastage; approved expenses and pending expense estimates; drawer counts, variances and handover differences; top sellers; and source coverage. Sales and cash remain sourced from their canonical ledgers, so stock adjustments do not add sale count or revenue. The Fast Food model cutoff is 240 minutes for new shops. Migration `1765800015500-online-stock` snapshots existing Fast Food shops and pins their nullable overrides to 0 minutes, preserving their prior midnight boundary; the migration integration test covers existing Fast Food, Kiryana and new Fast Food behavior. The optional `pnpm cutoff:backfill --shop-ids=<uuid,...>` script is a dry run by default and only applies explicitly requested NULL Fast Food overrides with `--apply`. The API contract and exceptional source coverage are tracked in [reporting-api.md](../../docs/qa/shop-launch/reporting-api.md).

## Phase 16 · Staff and operational permissions

Staff login uses a separate shop-scoped credential/session and a 12-hour staff token; staff do not receive panel refresh tokens. Owner `/shop/staff/**` routes use the panel bearer and the `staffAttendance` feature. Staff self routes use the staff session guard. Operations use the exact permission keys defined in the staff contract and enforce them on the backend. Migration `1765800047000-staff-default-roles` adds transactional role provisioning for shops created after migration `1765800019000-staff` and fills missing defaults on existing shops. `ON CONFLICT DO NOTHING` preserves custom roles and owner-edited default grants.

| Method and path | Purpose |
| --- | --- |
| `POST /api/v1/staff-auth/login` / `logout` | Create or revoke a staff session. |
| `POST /api/v1/staff-auth/password` | Set or change staff password. |
| `GET /api/v1/staff/me` | Read staff identity, roles and permissions. |
| `GET /api/v1/staff/me/attendance` / `summary` | Read monthly attendance and hours. |
| `POST /api/v1/staff/me/punches` | Clock in/out with one-time GPS check. An employee with an open shift may send `startNextShift: true` after a missed clock-out. The earlier unmatched start is retained but excluded from worked time until its end is approved. |
| `POST /api/v1/staff/me/corrections` | Request a missing punch or supply `originalPunchId` to replace an existing punch. Approval keeps the original visible with `replaced: true`. Only the replacement counts toward hours. |
| `POST /api/v1/staff/me/breaks/start` / `breaks/end` | Start or end a configured break using server time. |
| `GET/POST /api/v1/staff/me/leave` | Read or request leave. |
| `GET /api/v1/staff/me/leave-types` | Read active leave types. |
| `GET/POST /api/v1/shop/staff` | List or create shop staff. |
| `PATCH /api/v1/shop/staff/:staffId` | Update account, role, permission or schedule. |
| `POST /api/v1/shop/staff/:staffId/credentials/reset` | Issue one-time credentials and revoke sessions. |
| `GET/POST /api/v1/shop/staff/roles`, `PATCH /roles/:roleId` | Read or edit roles and permission grants. |
| `GET /api/v1/shop/staff/attendance` | Read attendance and correction requests. |
| `GET/PUT /api/v1/shop/staff/attendance/location` | Read or configure one-time GPS center/radius. |
| `POST /api/v1/shop/staff/attendance/corrections/:id/decision` | Approve or reject a correction. |
| `POST /api/v1/shop/staff/attendance/breaks/:id/decision` | Decide an over-limit break review. |
| `POST /api/v1/shop/staff/attendance/breaks/:id/recover` | Owner-only recovery for an open break: records a confirmed past end time and reason, then routes it to owner review. |
| `GET/POST /api/v1/shop/staff/leave-types`, `PATCH /leave-types/:typeId` | Configure leave types and allowances. |
| `GET /api/v1/shop/staff/leave` | Read shop leave requests. |
| `POST /api/v1/shop/staff/leave/:requestId/decision` | Approve/reject and record paid/unpaid split. |
| `GET /api/v1/shop/staff/:staffId/leave-balances` | Read an employee's allowance balances. |
| `PUT /api/v1/shop/staff/:staffId/leave-types/:leaveTypeId/allowance` | Set or clear an individual allowance. |

The staff API does not claim payroll, wage deductions, overtime pay, biometrics or continuous location tracking. Staff and owner/browser verification status remains separate from route registration.

## OpenAPI snapshot

The checked-in OpenAPI draft contains 209 paths, including staff break recovery and the current controller routes. `TS_NODE_TRANSPILE_ONLY=1 ts-node scripts/export-openapi.ts` completed, and the validator passed for OpenAPI 3.0.0, local references, bearer security and liveness. Normal export is currently blocked by `src/modules/pos/table-stock.service.ts:501`, where a returned table stock snapshot omits required `sourceLineId`; the release reviewer owns that compile fix. Rerun the normal exporter and validator after the backend compiles. This is a route/schema contract, not a claim that every route or business flow passed browser or launch QA.

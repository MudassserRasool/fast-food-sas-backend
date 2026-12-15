# FoodSaaS API

| Endpoint           | Access | Result                                                |
| ------------------ | ------ | ----------------------------------------------------- |
| GET /api/v1/health | Public | 200 with `{"success":true,"data":{"status":"ready"}}` |
| GET /api/docs      | Public | Swagger UI                                            |
| GET /api/docs-json | Public | OpenAPI JSON                                          |

When the database check fails, health returns 503 with `success: false`, `data: null` and an `error` containing `code: SERVICE_UNAVAILABLE`, a message and `requestId`. HTTP responses carry the same request ID in `X-Request-Id`.

Frontend service mappings will be added as business endpoints land.

Phase 1 defines the core tables and tenant composite keys in `schema.md`. Business endpoints remain scheduled for their respective feature phases. Prices and totals use integer PKR minor units. Each order preserves account ownership separately from the customer phone and name snapshots.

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

Panel login returns accessToken, refreshToken, expiresIn and a public user profile. Access tokens expire after 15 minutes. Refresh tokens rotate within a fixed seven-day family lifetime. Serialize refresh calls across tabs and requests. Refresh replay revokes the family. Logout revokes all sessions for the user. Profile writes accept only name. A request cannot override the authenticated shop through parameters, query or body fields.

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

| Operation | Endpoint | Access |
| --- | --- | --- |
| Upload online payment proof | `POST /api/v1/public/shops/:slug/payment-proofs` multipart (`file`, `phone`) | Guest or optional customer bearer |
| Create order | `POST /api/v1/public/shops/:slug/orders` | Guest or optional customer bearer; requires `Idempotency-Key` |
| Read guest order status | `GET /api/v1/public/orders/:id/status` with `X-Guest-Order-Token` | Guest credential |
| Attach replacement proof | `POST /api/v1/public/orders/:id/payment-proofs` with `uploadId` and guest token header, or customer bearer | Order owner |
| Read signed payment proof | `GET /api/v1/public/payment-proofs/:token` | Time-limited file token |
| List and read orders | `GET /api/v1/orders`, `GET /api/v1/orders/:id` | Own shopkeeper |
| Change order status | `PATCH /api/v1/orders/:id/status` | Own shopkeeper |
| Change payment status | `PATCH /api/v1/orders/:id/payment` | Own shopkeeper |
| Override/reset estimate | `PATCH /api/v1/orders/:id/estimate`, `POST /api/v1/orders/:id/estimate/reset` | Own shopkeeper |
| Revoke guest access | `POST /api/v1/orders/:id/guest-access/revoke` | Own shopkeeper |
| Customer history | `GET /api/v1/customers/me/orders?page=1&limit=20` | Customer bearer; account-owned orders only |

Checkout accepts only `items: [{ productId, quantity }]`, `paymentMethod` (`cod` or `online`), and optional guest `phone`, `name`, `address`, and `notes`. Product price, name, availability and prep time come from the shop's current catalog. Amounts are integer PKR minor units; the order estimate is the longest prep time among its lines. Guest retries with the same shop, key and normalized request return the same result, including the guest token. Reusing a key for a different request returns a conflict. The idempotency response is encrypted at rest using a required 32-byte `IDEMPOTENCY_ENCRYPTION_KEY`.

For online payment, upload a valid PNG or JPEG up to 5 MB first; the endpoint returns a one-use, 24-hour `uploadId`. Checkout claims that upload and returns `awaiting_confirmation`. A shopkeeper can confirm a payment or mark its proof `not_received`; a customer can attach a fresh proof only after that state. Proof URLs authorize one file and expire after 24 hours. The checkout response includes a prefilled WhatsApp URL after the order commits. `orders/:id/status` accepts `in_progress`, `done`, or `rejected`; rejection requires a nonblank `rejectionReason`. Estimates accept 1–1440 minutes; use the reset endpoint to restore the automatic value.

Order list filters include status, paymentStatus, search, from and to. Date filters are interpreted on Asia/Karachi calendar days. List responses include `data` and pagination `meta`. The backend expects minor-unit prices; frontend helpers must convert display rupees into integer PKR minor units before product writes.

## Realtime updates

Connect a Socket.IO client to the `/realtime` namespace and pass the current bearer access token in the handshake `auth.token` field. Guests instead pass `auth.orderId` and `auth.guestOrderToken`. The server derives panel shop rooms from the active session and validates guest tokens against the referenced order. Authenticated customers may request an order room with `order.watch` for an order they own. Never choose a shop room from client input. Refresh the corresponding HTTP resource after every initial connection or reconnect.

The server emits `order.created`, `order.updated`, `order.payment_updated`, `otp.requested`, and `shop.state_changed` after successful persistence. Payloads include `shopId` and `toneId`; order events also include the order reference and relevant state/revision fields. OTP notifications expose only `requestId`, never a phone or code. Shop events reach that shop's panel and platform administrators. Order events reach that shop's panel and authorized order room. Logout, shop suspension, and credential revocation close affected sockets. A principal may hold at most five simultaneous sockets.

## Receipts

| Operation | Endpoint | Access |
| --- | --- | --- |
| Generate current receipt | `POST /api/v1/orders/:id/receipt` | Own shopkeeper |
| Read receipt metadata | `GET /api/v1/orders/:id/receipt` | Own shopkeeper |
| Regenerate latest PDF | `POST /api/v1/orders/:id/receipt/regenerate` | Own shopkeeper |
| Reissue share link | `POST /api/v1/orders/:id/receipt/reissue` | Own shopkeeper |
| Revoke share link | `DELETE /api/v1/orders/:id/receipt` | Own shopkeeper |
| Open or download PDF | `GET /api/v1/public/receipts/:token` | Active receipt token |

Receipts include shop details and logo when readable, order date and number, customer details, line items, totals, payment method and current payment/order status, estimate, and the order revision. PDF files are private. The database stores only a SHA-256 hash of a random share token. New links expire after 30 days. Regeneration preserves a still-valid link and expiry while rendering the latest revision; reissue rotates the link, and revoke invalidates it. The public route returns an inline PDF with no-store caching.

## Dashboard statistics

| Operation | Endpoint | Access |
| --- | --- | --- |
| Platform dashboard | `GET /api/v1/admin/stats/dashboard?from=YYYY-MM-DD&to=YYYY-MM-DD` | Super admin |
| Shop dashboard | `GET /api/v1/shop/stats/dashboard?from=YYYY-MM-DD&to=YYYY-MM-DD&interval=hour` or `interval=day` | Own shopkeeper |

Dates are inclusive Asia/Karachi calendar days. If only one date is provided, it is used for both ends; if neither is provided, the dashboard uses today. The metric `completedOrderValueByCompletionTime` sums all completed order value, including unpaid completed orders, by `completed_at`. Rejected orders do not contribute. The platform dashboard returns shop status counts, order and active customer totals, completed value, daily order creation trends, and top shops. The shop dashboard returns today's order counts by status, date-filtered completed value, hourly or daily order creation trends, the ten newest orders, and top completed products.

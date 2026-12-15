# FoodSaaS API

| Endpoint | Access | Result |
| --- | --- | --- |
| GET /api/v1/health | Public | 200 with `{"success":true,"data":{"status":"ready"}}` |
| GET /api/docs | Public | Swagger UI |
| GET /api/docs-json | Public | OpenAPI JSON |

When the database check fails, health returns 503 with `success: false`, `data: null` and an `error` containing `code: SERVICE_UNAVAILABLE`, a message and `requestId`. HTTP responses carry the same request ID in `X-Request-Id`.

Frontend service mappings will be added as business endpoints land.

Phase 1 defines the core tables and tenant composite keys in `schema.md`. Business endpoints remain scheduled for their respective feature phases. Prices and totals use integer PKR minor units. Each order preserves account ownership separately from the customer phone and name snapshots.

## Panel authentication

| Frontend operation | Endpoint | Access |
| --- | --- | --- |
| adminLogin, shopLogin | POST /api/v1/auth/login | Public email and password |
| Refresh | POST /api/v1/auth/refresh | Refresh token |
| Logout | POST /api/v1/auth/logout | Panel bearer token |
| Own shop profile | GET, PATCH /api/v1/auth/shop/profile | Shopkeeper |
| Admin session | GET /api/v1/auth/admin/session | Super admin |
| Request password reset | POST /api/v1/auth/password-reset/request | Public email |
| Complete password reset | POST /api/v1/auth/password-reset/complete | Token and new password |

Panel login returns accessToken, refreshToken, expiresIn and a public user profile. Access tokens expire after 15 minutes. Refresh tokens rotate within a fixed seven-day family lifetime. Serialize refresh calls across tabs and requests. Refresh replay revokes the family. Logout revokes all sessions for the user. Profile writes accept only name. A request cannot override the authenticated shop through parameters, query or body fields.

Configure SMTP_URL, MAIL_FROM and PASSWORD_RESET_URL for password reset delivery. Reset tokens expire after 30 minutes and are consumed once. A password change revokes existing panel sessions.

## Storage and shop resolution

Set STORAGE_PATH to a persistent directory and FILE_SHARE_SECRET to a random value of at least 32 characters. Public catalog and private upload paths use separate directories. File access is routed through the feature owning the file. Signed share tokens authorize one path until expiry. Feature-specific ownership and revocation checks run before reads.

Public storefronts resolve by GET /api/v1/shops/public/:slug or GET /api/v1/shops/public/domain?hostname=shop.example.com. The hostname is an explicit lookup value and grants no panel access. Only connected normalized hostnames resolve. Connect DNS to the storefront deployment, provision TLS there, and pass the storefront hostname to the platform API. Configure the reverse proxy to replace forwarded headers from clients. Browser origins for connected shops are included in the dynamic origin allow-list in Phase 11.

A failed tone database insert removes its newly written file. Tone deletion changes database references before removing its file. A failed file removal can leave an orphan for the cleanup job, while database references continue to point to the replacement.

## Shop administration and tones

| Frontend operation | Endpoint | Access |
| --- | --- | --- |
| listShops | GET /api/v1/shops?page=1&limit=20&status=approved | Super admin |
| getShopBySlug | GET /api/v1/shops/public/:slug | Public |
| getShop, own settings | GET /api/v1/shops/me | Shopkeeper |
| updateShop | PATCH /api/v1/shops/:id or PATCH /api/v1/shops/me | Super admin or own shop |
| approveShop, suspendShop, reactivateShop | POST /api/v1/shops/:id/status | Super admin |
| setOtpMethod, setSuspensionOverride | PATCH /api/v1/shops/:id | Super admin |
| getSettings, updateSettings | GET, PATCH /api/v1/admin/settings | Super admin |
| listTones | GET /api/v1/tones | Panel users |
| addTone | POST /api/v1/tones with multipart name and file | Super admin |
| renameTone | PATCH /api/v1/tones/:id | Super admin |
| deleteTone | DELETE /api/v1/tones/:id?replacementId=uuid | Super admin |
| Tone playback | GET /api/v1/tones/:id/audio | Public |

Status changes accept action (approve, suspend or reactivate) and reason for suspension. Suspension revokes existing shopkeeper sessions in the same transaction as the shop change and audit entry. A connected domain can be assigned only after a hostname is set. Shopkeeper profile updates omit admin-controlled domain, OTP and suspension fields.

List results contain data and pagination metadata within the JSON result. Tone uploads allow WAV or MP3 with matching MIME and signature, up to 5 MB.

## Menu and images

| Frontend operation | Endpoint | Access |
| --- | --- | --- |
| listProducts | GET /api/v1/products | Shopkeeper |
| getProduct | GET /api/v1/products/:id | Shopkeeper |
| createProduct | POST /api/v1/products | Shopkeeper |
| updateProduct | PATCH /api/v1/products/:id | Shopkeeper |
| deleteProduct | DELETE /api/v1/products/:id | Shopkeeper |
| Category management | GET, POST /api/v1/categories and GET, PATCH, DELETE /api/v1/categories/:id | Shopkeeper |
| Storefront products | GET /api/v1/menu/:slug | Public under shop-state policy |
| Upload image | POST /api/v1/products/:id/images with multipart file | Shopkeeper |
| Reorder and set main | PATCH /api/v1/products/:id/images with ids and mainId | Shopkeeper |
| Delete image | DELETE /api/v1/products/:id/images/:imageId | Shopkeeper |

Product input uses categoryId, priceMinor and prepTimeMinutes. The frontend adapter converts major-unit numeric prices to integer PKR minor units. List filters accept page, limit, categoryId, search and sort (name, price or newest). Public menu responses include image IDs, ordering, main flag and URLs under /api/v1/menu/:slug/products/:productId/images/:imageId. These URLs enforce current shop state and return Cache-Control no-store.

PNG and JPEG uploads require matching MIME and signatures and permit at most 5 MB per image and five images per product. Files are stored under public/shopId/productId. A failed image record write removes the newly stored file. Deleting the main image selects the first remaining image as main. Reorder requests include every current image ID exactly once.

## Product import

Create a batch with POST /api/v1/product-import. Upload the CSV and ZIP separately to POST /api/v1/product-import/:id/files/csv and /files/zip using multipart file. POST /:id/validate returns per-row errors and missing-image warnings. POST /:id/commit imports eligible rows in one database transaction and returns imported and skipped rows. Repeat commit returns the stored result.

GET /api/v1/product-import/template downloads the exact CSV columns. GET /api/v1/product-import/prompt returns the menu conversion prompt. All import endpoints require a shopkeeper session and derive shop ownership from that session. Batches expire after one day. Replacing an upload invalidates validation. Validate again before commit if the source changes.

An explicit valid product ID updates that shop's product. Duplicate names are row errors. Missing images generate warnings while the product imports. Existing product images are retained, and adding images cannot exceed the five-image limit. Newly written files are removed when commit fails. CSV limits are 2 MB and 1000 rows. ZIP limits are 10 MB compressed, 50 MB decompressed and 5 MB per image.

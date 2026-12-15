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

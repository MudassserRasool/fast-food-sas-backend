# FoodSaaS API

| Endpoint | Access | Result |
| --- | --- | --- |
| GET /api/v1/health | Public | 200 with `{"success":true,"data":{"status":"ready"}}` |
| GET /api/docs | Public | Swagger UI |
| GET /api/docs-json | Public | OpenAPI JSON |

When the database check fails, health returns 503 with `success: false`, `data: null` and an `error` containing `code: SERVICE_UNAVAILABLE`, a message and `requestId`. HTTP responses carry the same request ID in `X-Request-Id`.

Frontend service mappings will be added as business endpoints land.

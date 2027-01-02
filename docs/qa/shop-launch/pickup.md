# Fast Food takeaway pickup backend

## Contract

- Online checkout accepts optional `fulfillmentMode: "delivery" | "takeaway"`. The default is delivery. Only shops assigned the `fast_food` model can request takeaway. Takeaway canonicalization removes any supplied address so retries with different delivery-only fields resolve to the same request fingerprint.
- Fast Food POS requests default to takeaway. Held bills do not receive a token until checkout; immediate POS checkout and running-bill preparation receive one in the transaction that completes checkout or starts preparation. Other models retain the prior POS behavior.
- An eligible order or sale exposes `fulfillmentMode`, `pickupToken`, `pickupBusinessDate`, and `pickupStatus`. Token and status are null before acceptance/preparation. The shared per-shop counter uses the effective shop cutoff against Asia/Karachi time. Tokens use `PYYMMDD-0001` and are unique for a shop and service date.
- Pickup status begins at `waiting`. Shop staff with `orders.manage` can update online orders via `PATCH /orders/:id/pickup-status`; POS staff with `pos.use` can update sales via `PATCH /pos/sales/:saleId/pickup-status`. The body is `{ "pickupStatus": "ready" | "collected" }`. Allowed transitions are waiting → ready → collected. Order rejection and running-bill cancellation set the status to cancelled as part of the lifecycle transaction.
- PostgreSQL rejects any later change or removal of the token, service date, or sequence number. Token allocation, the order/sale change, the counter increment, and audit writes commit together. Existing idempotency records include canonical fulfillment mode, so retries return the original result without allocating a second token.

## Verification evidence

- `pnpm exec tsc --noEmit` passed.
- Focused ESLint on the pickup-touched backend, DTO, migration, realtime, and integration-test files passed.
- `pnpm exec jest --runInBand src/modules/order/order.service.spec.ts src/modules/pos/pos.service.spec.ts` passed: 2 suites, 35 tests.
- `pnpm exec jest --config test/jest-integration.json --runInBand test/pickup-tokens.integration-spec.ts` passed against a uniquely named local PostgreSQL test database: 1 suite, 3 tests. Coverage includes concurrent sequence allocation, 4 AM cutoff rollover, per-shop counter isolation, canonical POS mode retries, and no second token on replay.
- The integration suite ran all registered migrations in the isolated database. It dropped that test database schema on teardown. Production was not accessed and no deployment was performed.

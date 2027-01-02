# Backend progress

## Phase 0 · Foundation

NestJS registers the health and documentation endpoints. Strict TypeScript, typed startup configuration, TypeORM migration commands, non-mutating CI lint, unit coverage, and PostgreSQL test suites are configured.

Use the pinned Node and pnpm versions, then run `pnpm install --frozen-lockfile`. Start the development and test databases with `docker compose up -d` and export the URLs from `.example.env`. After `pnpm build`, run `pnpm migration:run` and `pnpm migration:revert` against the intended development connection. The migration integration test uses the dedicated `food_test` connection and exercises the sample migration in both directions.

Coverage applies to `AppService` and `DatabaseService`. The latter has no executable branches, so its branch threshold is exempt. Business modules remain out of the application graph until their phases.

Remote CI must pass on this phase's commit before Phase 1 starts.

Local verification passed with Node 25.3.0 and pnpm 10.26.1. Checks included frozen installation, lint, build, 11 unit tests with coverage, one migration integration test, four HTTP tests, and migration CLI run and revert from the production build. Database-backed checks used a separate `food_test` database in the running PostgreSQL 16 container.

GitHub Actions run 49543252579 passed all five checks for commit `d18e194`.

## Phase 1 · Core schema

In progress on `feat/phase-01-schema`. The table and constraint contract is in `docs/schema.md`.

The core migration and all 13 entity column maps now pass PostgreSQL checks. The integration suite currently has 19 passing tests, including schema rollback and reapply, cross-shop references, selected unique constraints, seed idempotency and snapshot preservation after product deletion. The remaining unique constraint cases and category deletion policy are now covered. Production admin provisioning is available through pnpm admin:provision.

Phase 1 local gates passed with 24 database integration tests, four HTTP tests and 11 unit tests. Coverage is 100% lines and 80% branches for each in-scope service. Lint and production build passed. The seed is tested twice in CI with stable counts. Remote CI is pending the phase push.

GitHub Actions run 49551409262 passed all five Phase 1 checks for commit dc6acdb.

## Phase 2 · Authentication

In progress on feat/phase-02-auth. Refresh sessions use a fixed seven-day family expiry. Concurrent refresh attempts using the same token are treated as replay and revoke the family. The frontend must serialize refresh calls. Access tokens remain valid after ordinary rotation while their session family remains active.

Phase 2 coverage includes AuthService, RolesGuard, TenantGuard, JwtAuthGuard and MailerService. The inherited JWT guard and the SMTP adapter have no application control-flow branches, so their branch thresholds are exempt. Authentication service coverage currently exceeds both thresholds.

Phase 2 HTTP tests now cover login, tenant input rejection on reads and writes, admin denial, suspension and reactivation of an existing session, concurrent refresh replay, expired access tokens and password-reset expiry and reuse. Local HTTP suite passes 14 tests. Unit coverage passes with 100% lines across the scoped files and 87.5% branches in AuthService. Controller and Passport strategy tests have been added for the final phase gate.

Final Phase 2 local verification includes 51 unit tests, 15 HTTP tests and 24 migration/constraint integration tests against the existing PostgreSQL container. HTTP checks also prove password-reset request throttling. Session and reset entity columns are checked against the migrated database alongside the core entities.

GitHub Actions run 49553425701 passed all five checks for Phase 2 commit 3a668b6.

## Phase 3 · Shops, platform administration, storage and tones

In progress on feat/phase-03-shops-storage.

Phase 3 local verification now passes 128 unit tests with coverage thresholds met, 25 HTTP tests and 24 PostgreSQL integration tests. Health checks remain bounded at 1.5 seconds while general database operations permit 30 seconds. Integration tests reset only the dedicated food_test schema before migration checks, allowing recovery from interrupted fixture cleanup.

GitHub Actions run 49556624212 passed all five Phase 3 checks for commit 3e29eba.

## Phase 4 · Menu

In progress on feat/phase-04-menu. Category operations scope every repository query by the authenticated shop. Category deletion maps the database active-product constraint to an HTTP conflict.

Phase 4 HTTP verification passes 36 tests, covering product/category ownership across two shops, stock visibility, inactive filtering, five-image enforcement, reordering, main-image replacement, deletion and image access under every suspension mode. The migration/constraint suite passes 24 tests. Public product responses include image routes that enforce the current shop state.

Phase 4 final local gates passed with 167 unit tests and per-service coverage thresholds met. CategoryService has 100% lines and 95% branches, ProductService has 100% lines and 92.59% branches. Lint, production build, database integration and HTTP suites passed. Remote CI is pending the phase push.

GitHub Actions run 49559191890 passed all five Phase 4 checks for commit cf7626f.

## Phase 5 · Product import

In progress on feat/phase-05-product-import. Imports use shop-owned batches with separate CSV and ZIP uploads, a one-day expiry, a stored validation report and an atomic commit result.

Phase 5 tests cover CSV and ZIP parsing, price normalization, invalid encoding, row errors, duplicate image filenames, decompressed size limits and traversal paths. HTTP checks cover a real upload/validate/commit fixture with the exact missing-image report, repeat commit, transaction rollback, image cleanup and expiry. Database suites use a 30-second test timeout to allow migration rollback and reapply under local load.

Phase 5 final local gates passed with 213 unit tests, 39 HTTP tests and 24 database integration tests. ProductImportService coverage is 99.08% lines and 87.01% branches. Lint and production build passed.

GitHub Actions run 49563087479 passed all five Phase 5 checks for commit 039f06a.

## Phase 6 · Customers, OTP and blocking

In progress on feat/phase-06-customers-otp. Customer sessions are shop-scoped and expire after 24 hours. Manual codes expire after five minutes, permit five attempts and use a one-minute resend cooldown. Request limits apply per phone and per IP.

Manual OTP ciphertext is encrypted with AES-256-GCM and revealed only through an authenticated shopkeeper route. SMS requests and checks use Twilio Verify behind an injectable provider. Provider timeouts do not consume a verification attempt; a fifth wrong code locks the request. The scheduled cleanup clears expired ciphertext and removes seven-day-old rate records. A suspension racing OTP verification cannot mint a customer session, and simultaneous verification consumes a code only once.

Phase 6 local gates passed: 249 unit tests across 32 suites, including coverage thresholds (OtpService 97.16% lines, 84% branches); 24 PostgreSQL integration tests; 42 HTTP tests across six suites; lint and production build. GitHub Actions run 49569641098 passed all five checks for commit 101a74d.

## Phase 7 · Orders

In progress on `feat/phase-07-orders`. Checkout derives product snapshots, totals, estimate and order number inside a PostgreSQL transaction. Idempotency is scoped by shop and stores an encrypted response so a guest retry receives the same access credential. Proof uploads are private, scoped to a shop and phone, and can be claimed once. Customer ownership remains separate from guest phone snapshots.

Implemented APIs cover guest and customer checkout/status, shopkeeper order listing and detail, status and payment transitions, estimate override/reset, guest-token revocation, and time-limited proof links. Status changes update revision and audit history. Karachi day boundaries are used for order list date filters.

Phase 7 local gates pass: 28 OrderService unit tests plus 3 optional-auth guard tests; 47 HTTP tests across seven suites, including concurrent retries, a full guest order lifecycle, replacement payment proof, and suspension/stock serialization races; 26 PostgreSQL constraint and migration tests. OrderService coverage is 98.47% lines and 84.12% branches; OptionalCustomerAuthGuard is 100% for both. Lint and production build pass. GitHub Actions run 49650850325 passed all five checks for commit ee5e63e.

## Phase 8 · Real time

Implemented the `/realtime` Socket.IO namespace. Panel and customer connections authenticate against signed access tokens and active database sessions; shop rooms are derived from the stored user tenant. Guest access tokens are hashed and checked against the order grant, and guests can join only their own order room. Shop and order events publish after the database transaction commits. OTP events contain only the request reference. Logout, session revocation and shop suspension disconnect affected shopkeeper sockets. Connections are limited to five per principal. Clients should refresh state over HTTP after connecting or reconnecting.

Phase 8 local gates passed: 286 unit tests across 35 suites with coverage thresholds met (91.77% lines and 70.42% branches for the realtime gateway); 26 PostgreSQL integration tests; 49 HTTP/socket e2e tests across eight suites; lint and production build. The socket e2e suite exercises two isolated shop connections, guest order access, order and OTP events, and logout disconnection. GitHub Actions run 49653664344 passed all five checks for commit d004463.

## Phase 9 · Receipts

Implemented PDF receipts through a PDFKit adapter. A receipt includes the shop identity and logo where readable, order and customer details, item snapshots, totals, payment and order status, estimate, and the order revision. Each order has one current receipt row and private stored PDF. Random public tokens are hashed in the database, expire after 30 days, and can be regenerated while retaining a valid link, reissued with a new token, or explicitly revoked. Generation locks the order row while assembling and publishing the revision snapshot.

Phase 9 local gates passed: 293 unit tests across 36 suites with thresholds met (ReceiptService 100% lines and 82.14% branches); 26 PostgreSQL integration tests; 50 HTTP e2e tests across eight suites, including real PDF generation, fetch, concurrent regeneration, tenant denial, expiry and revocation; lint and production build. GitHub Actions run 49655982719 passed all five checks for commit f697e1d.

## Phase 10 · Dashboards

Implemented role-scoped platform and shop dashboards. Completed order value includes all completed orders regardless of payment status and is filtered and grouped by `completed_at`; rejected orders are excluded. Date ranges use inclusive Asia/Karachi calendar days. The shop dashboard includes today's status counts, hourly/daily order creation trends, ten recent orders and top completed products. Existing indexes cover tenant scoped orders and completed orders.

Phase 10 local gates passed: 296 unit tests across 37 suites with coverage thresholds met (StatsService 100% lines and 84% branches); 26 PostgreSQL integration tests; 53 HTTP e2e tests across nine suites, including known totals over the Karachi midnight boundary and shop tenant isolation; lint and production build. GitHub Actions run 49657808904 passed all five checks for commit fdf62bb.

## Phase 11 · Hardening and delivery

Implemented Helmet headers, exact-origin CORS for configured frontends and connected non-deleted shop domains, a global 60-request-per-minute limit, request ID/status/duration logs, a privacy-safe server-error tracking hook, process liveness, scheduled abandoned-upload cleanup, and opt-in Karachi-day stock reset (disabled by default). Added a Node 25.3.0 production image with pinned pnpm 10.26.1, non-root runtime, healthcheck, persistent private storage, Compose PostgreSQL and one-shot migrations, plus backup and recovery tooling. The index review added ordered tenant order-list and platform order-date indexes in a reversible migration; existing pagination and query paths were reviewed, and the eight-checkout concurrency burst is the local checkout load smoke (not a production-scale benchmark). OpenAPI declares bearer auth, exports to `docs/openapi.json`, and has a local-reference validator. `docs/API.md` maps current demo frontend services to backend APIs and describes the two-shop HTTP regression matrix. The CI workflow also builds the production image.

Final local verification passed: lint and production build; 301 unit tests across 38 suites with 96.84% line and 83.70% branch coverage; 26 PostgreSQL integration tests, including index creation and rollback; 60 HTTP e2e tests across ten suites, including the expanded two-shop tenant matrix and eight-request independent checkout burst; OpenAPI validation for all 62 paths; production image build; all seven migrations on the exact production image; readiness/liveness; and storage surviving an API restart. The PostgreSQL custom dump plus file archive restore was exercised into isolated targets before the final index-only migration; that migration changes no stored data. Remote CI remains pending.

Render is the deployment target Mudasser expects to use. Added `render.yaml` for a Docker web service, same-region managed PostgreSQL 16, a persistent storage disk, generated signing secrets, prompted encryption/CORS secrets, health readiness, and migrations in Render's pre-deploy command. The API derives the Render public URL for proof links, and the Docker image is configured for Render's SSH file-transfer workflow. `docs/deployment.md` now documents Render Blueprint creation, paid-resource requirements, single-instance disk limits, environment setup, coordinated database/file backup, restore, and smoke steps. Mudasser plans to perform the live Render deployment himself; no Render workspace or service was created or modified here. Local Docker production-image deployment was smoke-tested as described above.

GitHub Actions run [49703478533](https://github.com/MudassserRasool/fast-food-sas-backend/actions/runs/49703478533) passed all six jobs (lint, build, coverage, PostgreSQL integration, e2e, and production image) for commit `38c22df`.

## Phase 12 · Shop models and feature access

Implemented persisted business models and per-shop feature overrides. Super admins can create and edit defaults, assign or clear a model on a shop, and read or change shop overrides. Shopkeepers can read effective access and set or reset their own overrides. Effective access resolves live as shop override, assigned model default, legacy online-order default, then off; all writes record actor and before/after values in the existing audit log. Pending and suspended shopkeepers remain denied by authentication, and disabling online orders blocks public menu reads, menu images, payment-proof uploads, and new checkout requests. Exported `FeatureGuard` and `@RequiresFeature` for later panel modules.

Added migration `1765800014000-shop-feature-controls.ts` and Prisma runtime models. The migration is registered but was not applied to the existing database. Existing unassigned shops preserve online ordering and receive no new module access. Fast Food and Kiryana defaults are seeded with online orders, POS, inventory, supplier Khata, expenses, cash reconciliation, reports, and attendance enabled; Fast Food enables kitchen display/tickets, and Kiryana enables customer Khata. The migration integration test now rolls newer migrations back dynamically before exercising Pansari theme rollback.

Focused verification so far: Prisma schema validation/generation, backend production TypeScript compilation, and 60 scoped ShopFeatureService, OrderService, and ProductService unit tests pass. Isolated PostgreSQL migration and HTTP verification remains pending; no deployment was performed.

## Shop launch extension · Phases 12–16 current integration checkpoint

The shared application now registers the launch modules for inventory, suppliers, POS, customer Khata, kitchen/tables, registers/expenses, reporting and staff, and the ordered TypeORM list includes the related migrations through `1765800023000-operational-actors`. The endpoint inventory and current contracts are documented in `docs/API.md`; module-level contracts and unresolved handoffs remain in [shop-launch QA](../../docs/qa/shop-launch/).

| Phase | Current implementation | Remaining verification / handoff |
| --- | --- | --- |
| 13 · Inventory and suppliers | Stock ledger, inventory endpoints, supplier accounts/purchases/claims and feature guards are registered. | End-to-end purchase/return and concurrent stock behavior still need the full launch regression; retain the supplier/inventory contracts as the source of module detail. |
| 14 · Transactions | POS completion is connected to canonical online sales in the order transaction. Table item cancellation handles reserved stock release/waste, and settlement/cancellation migrations are registered. | Full cross-ledger reconciliation and repeat staff-role browser journeys remain open; no release sign-off is implied. |
| 15 · Reports | Daily financial report, cutoff projections, signed shortage-correction COGS and source coverage are registered and documented. Migration `1765800015500-online-stock` snapshots existing Fast Food shops and pins them to a 0-minute cutoff while new Fast Food shops inherit 240 minutes. | Full dashboard and cross-ledger release QA remain open. |
| 16 · Staff | Staff sessions, attendance/leave endpoints, operational actor registry and annotated staff permissions are registered. Break recovery migration `1765800040000` and the owner-only recovery route are included. | Focused unit, isolated PostgreSQL and frontend input checks passed; broader staff browser and cross-module role regression remain open. |

The OpenAPI draft was regenerated from `AppModule` in transpile-only mode and validated locally: OpenAPI 3.0.0, 209 paths, resolved local references, bearer security and liveness. Normal export currently fails on the unrelated table-stock `sourceLineId` type error in `src/modules/pos/table-stock.service.ts:501`; regenerate normally after that compile fix. This verifies the draft route/schema snapshot, not browser behavior or release readiness.

Focused checks recorded in this workspace include the operating-policy HTTP/migration suite (4 tests) against a disposable local PostgreSQL database; reporting projection tests (5) and its isolated PostgreSQL repository integration test (1); and module-specific inventory, Khata, kitchen, register and staff tests described in their QA contracts. The report repository integration applied all 23 registered migrations and covered a completed sale, return, cutoff lookup and signed shortage-correction COGS adjustment. Temporary databases used for these checks were removed.

Remaining launch dependencies include browser/role regression across shop and staff panels and cross-ledger financial reconciliation. The focused integration evidence below does not replace full launch suites, a clean workspace build or deployment verification; none are claimed by this checkpoint.

### Phase 16 staff verification update

The owner recovery path for a missed break records an owner-confirmed end timestamp and reason, keeps the break in `recovered_for_review`, and does not silently approve a deduction. Migration `1765800040000-staff-break-recovery` is registered after the attendance-acceptance migration and is additive for databases where migration `1765800032000` already ran. Migration `1765800047000-staff-default-roles` provisions the four predefined roles transactionally on every new shop and adds missing defaults to existing shops without overwriting custom rows or owner changes. The staff contract records duplicate-open-break preservation and the owner recovery workflow.

The focused staff run passed 22 backend unit tests and 14 PostgreSQL integration tests using a disposable database/container. The role-provisioning regression also passed both operational-staff and POS-approval e2e suites (6 tests). Coverage includes role union with per-person deny precedence, owner-only decisions, GPS radius rejection and exemption, failed-GPS reason retention, missed-end/next-shift behavior, concurrent attendance and leave decisions, and migration compatibility. Schedule calculation verifies 160 worked hours + 8 paid leave hours + 16 excused unpaid hours = 184 credited hours and 24 remaining toward the 208-hour target; fixed overnight and flexible schedules include day-off and unpaid-break cases, with unpaid break time deducted once. Two frontend recovery input tests and an isolated frontend TypeScript check passed. Existing browser evidence in the QA handoff covers cashier login, POS hold/cancel, leave and attendance replacement; these new radius/exemption/recovery combinations were not browser-retested.

### Staff attendance follow-up

Migration 1765800030000 adds an employee-scoped reference to the punch being corrected and an effective-punch view. Deploy the migration before using the updated attendance service. Existing corrections remain additions because earlier records do not identify a replaced punch. Staff can start a new shift while an earlier missing end awaits approval. Leave balances begin accruing in the later of the employee and leave policy creation periods in Karachi. Overlapping approved leave dates require a single split request.

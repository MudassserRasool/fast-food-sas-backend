# Production deployment and recovery

## Render target

The root `render.yaml` Blueprint creates a Render Postgres database and a Docker web service in Singapore, attaches a persistent disk at `/data/storage`, runs TypeORM migrations as the paid web service's pre-deploy command, and uses `/api/v1/health` as the readiness check. `PUBLIC_API_URL` is populated from Render's generated `RENDER_EXTERNAL_URL`; the API appends `/api/v1` when building payment-proof links. The Blueprint waits for linked Git checks before automatic deployment.

Create a Blueprint in the Render Dashboard from this repository and branch, review the two resources and their plans, and enter the prompted values:

- `CORS_ALLOWED_ORIGINS`: comma-separated exact HTTPS origins for the frontend.
- `OTP_ENCRYPTION_KEY`: a new 32-byte value; `openssl rand -hex 16` creates 32 ASCII characters suitable for this setting.
- `IDEMPOTENCY_ENCRYPTION_KEY`: generate a separate value with the same command.

Render generates `JWT_SECRET` and `FILE_SHARE_SECRET`. Keep all four secrets in Render's environment settings and preserve them during restore. Add Twilio and SMTP variables in the service's Environment page only when those integrations are configured. The API and database must stay in the same Render region to use the private database URL.

This configuration requires paid resources: Render only provides persistent disks and pre-deploy commands to paid web services, and a free Render Postgres database expires after 30 days and does not include backups. Verify current compute and storage prices before creating the Blueprint. Persistent disks are limited to one service instance and make redeploys briefly unavailable; keep the API at one instance while it stores files on the disk. These limits follow Render's [persistent disk](https://render.com/docs/disks), [deploy command](https://render.com/docs/deploys), [free service](https://render.com/docs/free), and [Blueprint](https://render.com/docs/blueprint-spec) rules.

After the first deployment, verify both `https://<service>.onrender.com/api/v1/health/live` and `/api/v1/health`, then run the smoke steps below. Add the frontend's exact HTTPS origin to `CORS_ALLOWED_ORIGINS`. The API can also allow connected shop domains dynamically.

## Integration staging and pilot

Use the latest `feat/api-integration-07-realtime` branch in both repositories for the integrated candidate. Record both exact commits and deploy them to the approved staging frontend and API projects before piloting. Use a separate database, storage volume, and secret set for staging. Build the frontend with `NEXT_PUBLIC_API_URL=https://api.example.com/api/v1` using the staging API origin. Set the backend's `PUBLIC_API_URL` to that HTTPS API origin and add the exact staging frontend origin to `CORS_ALLOWED_ORIGINS`. Preserve the incoming storefront hostname at the frontend. If the API sits behind a reverse proxy, forward WebSocket upgrades at `/socket.io/`.

- Verify API readiness, then sign in as an admin and shopkeeper against staging.
- Run the order flow with two test shops. Check scoped menus and order lists, one order on checkout retry, receipt access and revocation, and that shop order notifications reach only the owning panel. Disconnect and reconnect a tracking page during a status update and confirm it catches up.
- Verify that the pilot shop hostname resolves to its approved frontend and that HTTPS presents a trusted certificate for that hostname. Set the shop's domain status to Connected only after those checks. Visit the domain root, confirm it opens the intended shop, and verify the API returns the exact storefront origin in a CORS preflight.
- Confirm the intended OTP delivery mode. For SMS, use the approved Twilio Verify staging credentials and test recipient. For first-time shopkeeper access, check that `PASSWORD_RESET_URL` points to the deployed frontend's `/password-reset` route and that SMTP delivers the link.
- After staging passes, use the approved pilot shop for an end-to-end order and verify the customer and shopkeeper views on its live domain.

## Runtime requirements

Run the API as the provided production image on Node 25.3.0 Alpine. It binds to the platform's `PORT`; Render supplies port 10000 for the web service. Route `/api/v1/health/live` as the container liveness probe and `/api/v1/health` as the readiness check. Keep PostgreSQL private to the API network. `STORAGE_PATH` must point to durable, writable storage mounted at `/data/storage`; the image runs as the unprivileged `node` user. Render's Blueprint keeps this disk-backed API to one instance. In other hosting environments, do not scale API replicas with local disk unless the provider mounts the same durable volume to every replica. Use a managed PostgreSQL service or a private persistent PostgreSQL volume, enable automated snapshots, and restrict database ingress to the API and operator network.

## Configuration

Set these secrets in the provider's secret manager, not in the image or source control:

- `DATABASE_URL`: PostgreSQL URL reachable from the API and migration job.
- `JWT_SECRET`, `FILE_SHARE_SECRET`: unique random values of at least 32 characters.
- `OTP_ENCRYPTION_KEY`, `IDEMPOTENCY_ENCRYPTION_KEY`: separate random values of exactly 32 bytes each. Preserve them during restore; rotating them makes outstanding encrypted values unreadable.
- `PUBLIC_API_URL`, `CORS_ALLOWED_ORIGINS`: public HTTPS API base URL and comma-separated exact HTTPS frontend origins. Connected, non-deleted shop domains are checked at runtime; shop state is enforced by the API routes.
- `STORAGE_PATH=/data/storage`; mount durable storage at that path.
- Twilio and SMTP variables only when those providers are configured. Keep `ENABLE_SCHEDULED_STOCK_RESET=false` unless the business explicitly wants a daily Karachi-day reset.

Set the database pool limits for the host's connection budget. Use a separate least-privilege migration credential for the migration job when the database supports it. Set `NODE_ENV=production` and `PORT=3001`.

## Build, migrate, deploy

1. Build the immutable image from the reviewed commit and tag it with the commit SHA: `docker build -t food-saas-api:<sha> .`.
2. Verify the image healthcheck and that `/data/storage` is writable by the runtime user.
3. Back up the current database and storage before a release with `BACKUP_DIR=/secure/backups COMPOSE_ENV_FILE=/secure/food-saas.env COMPOSE_PROJECT_NAME=food-saas ./scripts/backup-production.sh` for Compose deployments. `COMPOSE_ENV_FILE` is optional when Compose variables are already supplied by the environment.
4. Run migrations once as a release job using the same image and environment: `docker compose -f docker-compose.production.yml --profile ops run --rm migrate`. Do not run migration jobs concurrently with each other.
5. Deploy the API image, wait for `/api/v1/health/live` and `/api/v1/health` to pass, then smoke-test public menu, authenticated panel access, checkout, and receipt generation in a controlled environment. On Render, the Blueprint's pre-deploy command runs migrations before startup. The pre-deploy process has no access to the persistent disk; the migrations must continue to operate on PostgreSQL only.
6. Keep the prior image available for rollback. Roll back the application image only when the database migration remains backward-compatible; otherwise restore the pre-release database and files together.

The included Compose file remains a local production-image smoke and single-host reference with persistent named volumes and a one-shot migration profile. For Render, use the root `render.yaml` Blueprint described above.

## Backup and restore

The backup script creates a timestamped directory containing a PostgreSQL custom-format dump and an archive of the private storage directory, both readable only by the operator. Copy completed backups off-host to encrypted object storage with retention and access controls. Verify checksums after transfer. Schedule backups and periodically perform a restore drill in an isolated environment.

To restore, stop writes, restore the database dump into the intended PostgreSQL database with `pg_restore --clean --if-exists --no-owner --dbname="$DATABASE_URL" <database.dump`, restore the storage archive to the configured persistent storage root, restore the exact encryption/signing keys from the secret manager, and verify ownership/permissions for the runtime user. Start the application only after both database and files are restored. Validate health, menu image access, private payment-proof access, and receipt links. Database and file backups must be from the same maintenance window because rows refer to files by path.

### Render backup and restore

Use Render's paid Postgres service and persistent disk. Render Postgres offers managed backups and point-in-time recovery on paid plans, and persistent disks receive daily snapshots retained for seven days. Those provider snapshots are independent; make a coordinated logical database and file backup for a restore that must keep database paths aligned with files.

For a consistent manual backup, enable maintenance mode for the API first so requests cannot modify data during capture. Copy the database's external URL from its Connect page into your operator shell as `RENDER_DATABASE_EXTERNAL_URL` (external Render Postgres connections require TLS):

```sh
pg_dump --format=custom --no-owner "$RENDER_DATABASE_EXTERNAL_URL" --file food-saas.dump
```

Set up an SSH key in Render Account Settings. The Dockerfile creates `/home/node/.ssh` with the permissions Render requires for SSH sessions. From the API service's Shell page, create the file archive from the mounted disk:

```sh
tar -czf /tmp/food-saas-storage.tgz -C /data storage
```

Use the SSH username and host shown in the Render Dashboard's Connect menu for the service's region. Copy `/tmp/food-saas-storage.tgz` off the service with `scp -s <service-user>@ssh.singapore.render.com:/tmp/food-saas-storage.tgz ./food-saas-storage.tgz`. Store both files in encrypted off-host storage and record checksums. Disable maintenance mode after the backup completes. Repeat the capture regularly and perform an isolated restore drill.

For restore, enable maintenance mode and restore the dump to the Render Postgres external URL:

```sh
pg_restore --clean --if-exists --no-owner --dbname="$RENDER_DATABASE_EXTERNAL_URL" food-saas.dump
```

Copy the storage archive to `/tmp` on the API service using `scp -s ./food-saas-storage.tgz <service-user>@ssh.singapore.render.com:/tmp/food-saas-storage.tgz`, then extract it in the Shell page:

```sh
tar --no-same-owner -xzf /tmp/food-saas-storage.tgz -C /data
```

Restore the original encryption and signing secrets in the Render service Environment page, verify `/data/storage` is writable by the `node` user, and smoke-test readiness, a catalog image, a private payment-proof link, and a receipt link before disabling maintenance mode. Use the same Render region and disk-backed service; a one-off pre-deploy or ephemeral instance cannot access the attached disk.

## Database changes

Migrations are explicit and live in `src/core/database/migrations`. Review each migration for lock duration and backward compatibility. Take a backup, run exactly one migration job, verify readiness and smoke flows, then proceed with application rollout. Never use TypeORM schema synchronization in production. Test rollback and forward reapply against a disposable PostgreSQL instance before release; production rollback should use a reviewed down migration or a coordinated backup restore, not an automatic startup action.

## Operational checks

Structured request logs include request ID, method, and duration. The error hook records request ID, method, route template, and exception type for server errors; it deliberately omits request data and exception contents. Replace `StructuredErrorTrackingHook` with an approved monitoring adapter to export these events. Alert on readiness failures, repeated 5xx responses, storage capacity, database capacity, backup age, and failed migration jobs. Keep log retention and access aligned with the data policy.

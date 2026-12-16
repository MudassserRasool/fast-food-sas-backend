#!/bin/sh
set -eu

: "${BACKUP_DIR:?Set BACKUP_DIR}"
compose_file=${COMPOSE_FILE:-docker-compose.production.yml}
compose() {
  if [ -n "${COMPOSE_ENV_FILE:-}" ]; then
    docker compose -p "${COMPOSE_PROJECT_NAME:-food-saas}" --env-file "$COMPOSE_ENV_FILE" -f "$compose_file" "$@"
  else
    docker compose -p "${COMPOSE_PROJECT_NAME:-food-saas}" -f "$compose_file" "$@"
  fi
}

umask 077
mkdir -p "$BACKUP_DIR"
timestamp=$(date -u +%Y%m%dT%H%M%SZ)
temporary=$(mktemp -d "$BACKUP_DIR/.food-saas-backup.XXXXXX")
trap 'rm -rf "$temporary"' EXIT HUP INT TERM

compose exec -T postgres sh -c \
  'pg_dump --format=custom --no-owner -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
  > "$temporary/database.dump"
compose exec -T api sh -c \
  'tar -C /data -czf - storage' > "$temporary/storage.tar.gz"
printf 'created_at_utc=%s\n' "$timestamp" > "$temporary/manifest.txt"
mv "$temporary" "$BACKUP_DIR/$timestamp"
trap - EXIT HUP INT TERM
printf 'Backup written to %s/%s\n' "$BACKUP_DIR" "$timestamp"

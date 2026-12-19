#!/usr/bin/env bash
# Nightly Postgres dump, keeps 14 days. Cron (as the deploy user):
#   30 2 * * * /srv/mailroom/deploy/backup.sh >> /srv/backups/mailroom/backup.log 2>&1
set -euo pipefail
cd "$(dirname "$0")/.."
DEST="${BACKUP_DIR:-/srv/backups/mailroom}"
mkdir -p "$DEST"
STAMP=$(date +%Y-%m-%d_%H%M)
docker compose exec -T db pg_dump -U emailapp -Fc emailapp > "$DEST/emailapp_$STAMP.dump"
find "$DEST" -name 'emailapp_*.dump' -mtime +14 -delete
echo "$(date -Is) backup ok: $DEST/emailapp_$STAMP.dump"

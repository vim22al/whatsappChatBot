#!/bin/sh
# Daily backup of the AVP WhatsApp bot database. Runs on the VPS host from root's crontab:
#   0 21 * * * /opt/avp-whatsapp-bot/backup.sh >> /var/backups/avp-whatsapp-bot/backup.log 2>&1
# (21:00 UTC = 02:30 IST). Finds the database container by its label, so it keeps working when
# Coolify redeploys the app. Writes a compressed pg_dump (custom format) and keeps 7 days.
set -eu
umask 077

BACKUP_DIR="${BACKUP_DIR:-/var/backups/avp-whatsapp-bot}"
KEEP_DAYS="${KEEP_DAYS:-7}"

log() { echo "$(date -u '+%Y-%m-%dT%H:%M:%SZ') $*"; }

ids=$(docker ps -q --filter label=avp.whatsapp-bot.role=db --filter status=running)
count=$(printf '%s' "$ids" | grep -c . || true)
if [ "$count" -ne 1 ]; then
  log "ERROR: expected 1 running database container (label avp.whatsapp-bot.role=db), found $count"
  exit 1
fi

mkdir -p "$BACKUP_DIR"
file="$BACKUP_DIR/whatsapp_bot-$(date -u +%Y%m%d-%H%M%S).dump"

# The database user and name come from the container's own environment, not from this script
if docker exec "$ids" sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom' > "$file.partial"; then
  mv "$file.partial" "$file"
  log "OK $file ($(du -h "$file" | cut -f1))"
else
  rm -f "$file.partial"
  log "ERROR: pg_dump failed"
  exit 1
fi

# Keep the last KEEP_DAYS days of dumps (the one just written is never older than that)
find "$BACKUP_DIR" -maxdepth 1 -type f -name 'whatsapp_bot-*.dump' -mtime +"$((KEEP_DAYS - 1))" -print -delete \
  | while read -r old; do log "deleted $old"; done

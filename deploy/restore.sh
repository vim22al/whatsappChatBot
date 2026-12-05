#!/bin/sh
# Restore the AVP WhatsApp bot database from a dump made by backup.sh. Run on the VPS as root.
#   restore.sh --check FILE   restore into a scratch database, print row counts, drop it again
#                             (the live database is not touched)
#   restore.sh FILE           replace the live database with FILE: backs up the current data first,
#                             stops the app, restores, starts the app (asks to type "restore")
set -eu
umask 077

usage() { echo "usage: $0 [--check] /var/backups/avp-whatsapp-bot/whatsapp_bot-YYYYmmdd-HHMMSS.dump" >&2; exit 2; }
check=0
if [ "${1:-}" = "--check" ]; then check=1; shift; fi
file="${1:-}"
[ -n "$file" ] && [ -f "$file" ] || usage

container() { # the one running container with this role label
  ids=$(docker ps -q --filter "label=avp.whatsapp-bot.role=$1" --filter status=running)
  n=$(printf '%s' "$ids" | grep -c . || true)
  if [ "$n" -ne 1 ]; then echo "ERROR: expected 1 running '$1' container, found $n" >&2; exit 1; fi
  echo "$ids"
}

row_counts() { # exact row count of every table in database $1
  docker exec -i "$db" sh -c "psql -U \"\$POSTGRES_USER\" -d $1 -v ON_ERROR_STOP=1 -P footer=off" <<'SQL'
SELECT table_name AS "table",
       (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM public.%I', table_name), false, true, '')))[1]::text::bigint AS "rows"
FROM information_schema.tables
WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
ORDER BY 1;
SQL
}

db=$(container db)

if [ "$check" -eq 1 ]; then
  docker exec -e PGOPTIONS='-c client_min_messages=warning' "$db" \
    sh -c 'dropdb -U "$POSTGRES_USER" --if-exists restore_check && createdb -U "$POSTGRES_USER" restore_check'
  docker exec -i "$db" sh -c 'pg_restore -U "$POSTGRES_USER" -d restore_check --no-owner --no-privileges --exit-on-error' < "$file"
  row_counts restore_check
  docker exec "$db" sh -c 'dropdb -U "$POSTGRES_USER" restore_check'
  echo "OK: $file restores cleanly (scratch database dropped again)."
  exit 0
fi

printf 'This replaces ALL live bot data with %s.\nType "restore" to continue: ' "$file"
read -r answer
[ "$answer" = "restore" ] || { echo "Cancelled, nothing changed."; exit 1; }

echo "1/4 Backing up the current data first"
"$(dirname "$0")/backup.sh"

app=$(docker ps -q --filter label=avp.whatsapp-bot.role=app --filter status=running)
trap 'echo "RESTORE FAILED. The app is stopped. Fix the error above and run this again, or restore the newest dump in /var/backups/avp-whatsapp-bot (taken just now)." >&2' EXIT

echo "2/4 Stopping the app"
if [ -n "$app" ]; then docker stop "$app" > /dev/null; fi

echo "3/4 Restoring"
docker exec "$db" sh -c 'dropdb -U "$POSTGRES_USER" --force "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'
docker exec -i "$db" sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --no-privileges --exit-on-error' < "$file"
trap - EXIT

echo "4/4 Starting the app"
if [ -n "$app" ]; then docker start "$app" > /dev/null; else echo "(the app was not running; start it in Coolify)"; fi
db_name=$(docker exec "$db" printenv POSTGRES_DB)
row_counts "$db_name"
echo "Done."

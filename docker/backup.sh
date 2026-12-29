#!/bin/sh
# Writes a dump of the database to /backups every few hours and keeps the newest ones.
# Another backup tool is expected to copy that folder somewhere safe.
#   backup.sh          runs until it is stopped
#   backup.sh once     makes one backup now
umask 077

minutes=$((${BACKUP_EVERY_HOURS:-6} * 60))
keep=${BACKUP_KEEP:-12}

check_in() {
  [ -n "${GATUS_URL:-}" ] && [ -n "${GATUS_TOKEN:-}" ] || return 0
  wget -q -T 15 -O /dev/null --header "Authorization: Bearer $GATUS_TOKEN" --post-data '' \
    "${GATUS_URL%/}/api/v1/endpoints/xbftw-bot_backup/external?success=$1" ||
    echo 'Could not check in with Gatus'
}

backup() {
  name="xbftw-$(date -u +%Y%m%dT%H%M%SZ).dump"
  rm -f /backups/*.partial
  # Not compressed: tools like restic compress on their own, and then only store what changed.
  # Reading the dump back shows that it is complete. The final name appears only after that.
  pg_dump --format=custom --compress=0 --file="/backups/$name.partial" &&
    pg_restore --file=/dev/null "/backups/$name.partial" &&
    mv "/backups/$name.partial" "/backups/$name" || {
    rm -f "/backups/$name.partial"
    echo 'The backup failed'
    check_in false
    return 1
  }
  echo "Saved $name"
  # The names sort by time.
  ls -1 /backups/xbftw-*.dump | sort -r | tail -n "+$((keep + 1))" | while read -r old; do rm -f "$old"; done
  check_in true
}

if [ "${1:-}" = once ]; then
  backup
  exit
fi

while :; do
  # A failed backup leaves nothing new, so it is tried again after five minutes.
  [ -n "$(find /backups -name 'xbftw-*.dump' -mmin "-$minutes")" ] || backup
  sleep 300
done

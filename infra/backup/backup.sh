#!/usr/bin/env bash
# Daily logical backup. Cron: 15 2 * * * /opt/nusa/infra/backup/backup.sh >> /var/log/nusa-backup.log 2>&1
set -euo pipefail
DIR="${BACKUP_DIR:-/var/backups/nusa}"
KEEP_DAYS="${KEEP_DAYS:-14}"
mkdir -p "$DIR"
f="$DIR/nusa-$(date +%Y%m%d-%H%M%S).dump"
docker exec nusa-postgres pg_dump -U nusa_owner -d nusa -Fc > "$f.part"
mv "$f.part" "$f"
sha256sum "$f" > "$f.sha256"
find "$DIR" -name 'nusa-*.dump*' -mtime +"$KEEP_DAYS" -delete
echo "backup ok: $f ($(du -h "$f" | cut -f1))"
# Copy off the VPS, e.g.: rclone copy "$f" remote:nusa-backups/

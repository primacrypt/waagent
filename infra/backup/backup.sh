#!/usr/bin/env bash
# Daily logical backup. Cron: 15 2 * * * /opt/ordexhaust/infra/backup/backup.sh >> /var/log/ordexhaust-backup.log 2>&1
set -euo pipefail
DIR="${BACKUP_DIR:-/var/backups/ordexhaust}"
KEEP_DAYS="${KEEP_DAYS:-14}"
mkdir -p "$DIR"
f="$DIR/ordexhaust-$(date +%Y%m%d-%H%M%S).dump"
docker exec ordexhaust-postgres pg_dump -U ordexhaust_owner -d ordexhaust -Fc > "$f.part"
mv "$f.part" "$f"
sha256sum "$f" > "$f.sha256"
find "$DIR" -name 'ordexhaust-*.dump*' -mtime +"$KEEP_DAYS" -delete
echo "backup ok: $f ($(du -h "$f" | cut -f1))"
# Copy off the VPS, e.g.: rclone copy "$f" remote:ordexhaust-backups/

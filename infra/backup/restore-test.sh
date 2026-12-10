#!/usr/bin/env bash
# Restores the newest backup into a throwaway database and checks row counts. Run weekly.
set -euo pipefail
DIR="${BACKUP_DIR:-/var/backups/ordexhaust}"
f=$(ls -1t "$DIR"/ordexhaust-*.dump | head -1)
sha256sum -c "$f.sha256"
docker exec ordexhaust-postgres psql -U ordexhaust_owner -d postgres -qc "DROP DATABASE IF EXISTS ordexhaust_restore_test" -c "CREATE DATABASE ordexhaust_restore_test"
docker exec -i ordexhaust-postgres pg_restore -U ordexhaust_owner -d ordexhaust_restore_test --no-owner < "$f"
docker exec ordexhaust-postgres psql -U ordexhaust_owner -d ordexhaust_restore_test -tAc "SELECT 'conversations=' || count(*) FROM conversations UNION ALL SELECT 'messages=' || count(*) FROM messages UNION ALL SELECT 'knowledge_chunks=' || count(*) FROM knowledge_chunks"
docker exec ordexhaust-postgres psql -U ordexhaust_owner -d postgres -qc "DROP DATABASE ordexhaust_restore_test"
echo "restore test ok: $f"

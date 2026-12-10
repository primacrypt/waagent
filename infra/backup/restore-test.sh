#!/usr/bin/env bash
# Restores the newest backup into a throwaway database and checks row counts. Run weekly.
set -euo pipefail
DIR="${BACKUP_DIR:-/var/backups/nusa}"
f=$(ls -1t "$DIR"/nusa-*.dump | head -1)
sha256sum -c "$f.sha256"
docker exec nusa-postgres psql -U nusa_owner -d postgres -qc "DROP DATABASE IF EXISTS nusa_restore_test" -c "CREATE DATABASE nusa_restore_test"
docker exec -i nusa-postgres pg_restore -U nusa_owner -d nusa_restore_test --no-owner < "$f"
docker exec nusa-postgres psql -U nusa_owner -d nusa_restore_test -tAc "SELECT 'conversations=' || count(*) FROM conversations UNION ALL SELECT 'messages=' || count(*) FROM messages UNION ALL SELECT 'knowledge_chunks=' || count(*) FROM knowledge_chunks"
docker exec nusa-postgres psql -U nusa_owner -d postgres -qc "DROP DATABASE nusa_restore_test"
echo "restore test ok: $f"

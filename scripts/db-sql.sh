#!/usr/bin/env bash
# Apply the additive SQL migrations in server/src/db/sql/ (ordered, idempotent).
# Run after `npm run db:push`. Safe to re-run: every statement is
# IF NOT EXISTS / ADD COLUMN IF NOT EXISTS / DROP CONSTRAINT IF EXISTS.
set -euo pipefail
cd "$(dirname "$0")/.."

PG_CONTAINER="${CRESCENT_PG_CONTAINER:-crescent-postgres}"
shopt -s nullglob
files=(server/src/db/sql/*.sql)
if [ ${#files[@]} -eq 0 ]; then
  echo "no SQL files found in server/src/db/sql/"
  exit 0
fi
for f in "${files[@]}"; do
  echo "== $f"
  docker exec -i "$PG_CONTAINER" psql -U crescent -d crescent -v ON_ERROR_STOP=1 < "$f"
done
echo "applied ${#files[@]} file(s)"

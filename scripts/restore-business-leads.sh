#!/usr/bin/env bash
# Rebuilds one business's deleted leads from an older D1 export.
# Usage: scripts/restore-business-leads.sh OLD_EXPORT.sql CURRENT_EXPORT.sql business@email.com [--no-notes]
# Writes restore.sql. Nothing is changed in any database by this script.
set -euo pipefail
OLD_SQL="${1:?old export .sql}"; CUR_SQL="${2:?current export .sql}"; EMAIL="${3:?business email}"; NOTES="${4:-}"
EMAIL_LC=$(printf '%s' "$EMAIL" | tr 'A-Z' 'a-z' | sed "s/'/''/g")
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
sqlite3 "$WORK/old.db" < "$OLD_SQL"; sqlite3 "$WORK/cur.db" < "$CUR_SQL"
BID=$(sqlite3 "$WORK/old.db" "SELECT id FROM businesses WHERE lower(email)='$EMAIL_LC' LIMIT 1;")
[ -n "$BID" ] || { echo "No business with email $EMAIL in the old export." >&2; exit 1; }
CUR_BID=$(sqlite3 "$WORK/cur.db" "SELECT id FROM businesses WHERE id=$BID AND lower(email)='$EMAIL_LC';")
[ -n "$CUR_BID" ] || { echo "Business $BID is not in the current export under that email; stopping." >&2; exit 1; }
{
  echo "-- Restore deleted leads for business $BID ($EMAIL)"
  sqlite3 "$WORK/old.db" <<SQL
ATTACH '$WORK/cur.db' AS cur;
CREATE TEMP TABLE missing AS
  SELECT la.id AS assignment_id, la.lead_id, la.order_id
  FROM main.lead_assignments la
  WHERE la.business_id=$BID
    AND la.lead_id NOT IN (SELECT id FROM cur.leads)
    AND la.id NOT IN (SELECT id FROM cur.lead_assignments);
.mode insert leads
SELECT * FROM main.leads WHERE id IN (SELECT lead_id FROM missing);
.mode insert lead_assignments
SELECT * FROM main.lead_assignments WHERE id IN (SELECT assignment_id FROM missing);
SQL
  if [ "$NOTES" != "--no-notes" ]; then
    sqlite3 "$WORK/old.db" <<SQL
ATTACH '$WORK/cur.db' AS cur;
.mode insert lead_notes
SELECT * FROM main.lead_notes WHERE business_id=$BID
  AND lead_id NOT IN (SELECT id FROM cur.leads)
  AND id NOT IN (SELECT id FROM cur.lead_notes)
  AND assignment_id NOT IN (SELECT id FROM cur.lead_assignments);
SQL
  fi
  sqlite3 "$WORK/old.db" <<SQL
ATTACH '$WORK/cur.db' AS cur;
SELECT 'UPDATE lead_orders SET fulfilled_leads = fulfilled_leads + '||COUNT(*)||' WHERE id='||la.order_id||';'
FROM main.lead_assignments la
WHERE la.business_id=$BID AND la.order_id IS NOT NULL
  AND la.lead_id NOT IN (SELECT id FROM cur.leads)
  AND la.id NOT IN (SELECT id FROM cur.lead_assignments)
GROUP BY la.order_id;
SQL
} | sed -E 's/^INSERT INTO /INSERT OR IGNORE INTO /' > restore.sql
echo "Wrote restore.sql: $(grep -c 'INTO leads' restore.sql) leads, $(grep -c 'INTO lead_assignments' restore.sql) assignments, $(grep -c 'INTO lead_notes' restore.sql) notes."
echo "Review it, then run: npx wrangler d1 execute shedlr-leads --remote --file restore.sql"

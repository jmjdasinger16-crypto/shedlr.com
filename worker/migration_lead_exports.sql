-- ═══════════════════════════════════════════════════════════════
-- Migration: track which leads the owner has already exported to CSV (per business)
-- Run ONCE against production BEFORE deploying the worker that uses it:
--   npx wrangler d1 execute shedlr-leads --remote --file=worker/migration_lead_exports.sql --config worker/wrangler.jsonc
-- Re-running errors with "duplicate column name" — that is expected and harmless.
-- ═══════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS lead_exports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL,
  lead_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  undone_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_lead_exports_business ON lead_exports(business_id);
ALTER TABLE lead_assignments ADD COLUMN exported_at TEXT;
ALTER TABLE lead_assignments ADD COLUMN export_id INTEGER;

-- Separate first and last name on leads (needed for SalesGodCRM exports).
-- Run once, BEFORE deploying the Worker that writes these columns.
ALTER TABLE leads ADD COLUMN first_name TEXT;
ALTER TABLE leads ADD COLUMN last_name TEXT;
-- Backfill existing leads by splitting the combined name at the first space.
UPDATE leads SET
  first_name = CASE WHEN instr(trim(name), ' ') > 0 THEN substr(trim(name), 1, instr(trim(name), ' ') - 1) ELSE trim(name) END,
  last_name  = CASE WHEN instr(trim(name), ' ') > 0 THEN trim(substr(trim(name), instr(trim(name), ' ') + 1)) ELSE '' END
WHERE first_name IS NULL;

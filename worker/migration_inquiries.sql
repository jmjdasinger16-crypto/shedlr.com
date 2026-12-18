-- Reclassify past website contact-form submissions as inquiries.
-- Before this change every contact-form submission was saved as a 'pending_payment'
-- order priced from the category table, so it inflated revenue. Rows that were never
-- paid and never linked to a Stripe checkout are inquiries: zero quantity and value.
-- Paid, fulfilling, completed, canceled and refunded rows are left untouched.
-- Safe to run more than once.
UPDATE lead_orders
SET status = 'inquiry', quantity = 0, unit_price_cents = 0, total_cents = 0, updated_at = datetime('now')
WHERE status = 'pending_payment' AND paid_at IS NULL AND stripe_session_id IS NULL AND COALESCE(fulfilled_leads, 0) = 0;

// Owner-only bulk CSV export of every lead assigned to one business account.
import { leadNameParts } from "./lead-names.mjs";

// Columns match SalesGodCRM's contact import ("Define Mapping") by name and order,
// so each field maps itself. Shedlr has no gender, birth date, company, street
// address, ZIP or county for a lead, so those columns are left blank. Shedlr
// reference columns follow at the end; SalesGod ignores unmapped columns.
export const LEAD_EXPORT_COLUMNS = [
  ["First Name", "first_name"],
  ["Last Name", "last_name"],
  ["Phone", "phone"],
  ["Email", "email"],
  ["Gender", "gender"],
  ["Date of Birth", "date_of_birth"],
  ["Type", "category_label"],
  ["Company", "company"],
  ["Address", "address"],
  ["City", "city"],
  ["State", "state"],
  ["Zip Code", "zip"],
  ["County", "county"],
  ["Notes", "salesgod_notes"],
  ["Shedlr Lead ID", "lead_id"],
  ["Source", "source"],
  ["Submitted", "submitted_at"],
  ["Assigned", "assigned_at"],
];

// SalesGod has one Notes field: the lead's intake details first, then its note history.
const salesgodNotes = (row) => [String(row.message || "").replace(/\s+/g, " ").trim(), row.notes || ""].filter(Boolean).join(" | ");

// Quote every field that needs it, and neutralise spreadsheet formula injection (=, +, -, @).
export function csvCell(value) {
  let str = String(value ?? "");
  // Plain phone numbers such as "+1 806-555-0100" are not formulas; leave them as-is for import.
  if (/^[=+\-@\t\r]/.test(str) && !/^\+[\d\s().-]+$/.test(str)) str = `'${str}`;
  return /[",\r\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

export function exportFilename(business, now = new Date()) {
  const base = String(business?.company_name || business?.name || business?.email || "business")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "business";
  return `shedlr-leads-${base}-${business?.id ?? "x"}-${now.toISOString().slice(0, 10)}.csv`;
}

export function buildLeadsCsv(rows, categoryLabels = {}) {
  const lines = [LEAD_EXPORT_COLUMNS.map(([header]) => header)];
  for (const row of rows) {
    const record = { ...row, ...leadNameParts(row), category_label: categoryLabels[row.category] || row.category, salesgod_notes: salesgodNotes(row) };
    lines.push(LEAD_EXPORT_COLUMNS.map(([, key]) => record[key]));
  }
  // BOM so Excel opens UTF-8 names correctly.
  return "\ufeff" + lines.map(line => line.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

export async function exportBusinessLeads(db, businessId, { ids = null, categoryLabels = {} } = {}) {
  const business = await db.prepare("SELECT id, email, name, company_name FROM businesses WHERE id=?").bind(businessId).first();
  if (!business) return { status: 404, error: "Business not found." };
  const leads = (await db.prepare(`SELECT la.id AS assignment_id, la.lead_id, la.order_id, la.status AS assignment_status, la.assigned_at,
      l.name, l.first_name, l.last_name, l.email, l.phone, l.category, l.message, l.source, l.city, l.state, l.status AS lead_status, l.submitted_at
    FROM lead_assignments la JOIN leads l ON l.id = la.lead_id
    WHERE la.business_id=? ORDER BY la.assigned_at DESC, la.id DESC`).bind(businessId).all()).results || [];
  const wanted = ids && ids.length ? new Set(ids.map(String)) : null;
  const rows = wanted ? leads.filter(l => wanted.has(String(l.lead_id))) : leads;
  const notes = (await db.prepare("SELECT lead_id, author, content, created_at FROM lead_notes WHERE business_id=? ORDER BY created_at ASC, id ASC").bind(businessId).all()).results || [];
  const notesByLead = new Map();
  for (const n of notes) {
    const line = `[${String(n.created_at || "").slice(0, 10)}${n.author ? ` ${n.author}` : ""}] ${String(n.content || "").replace(/\s+/g, " ").trim()}`;
    notesByLead.set(String(n.lead_id), [...(notesByLead.get(String(n.lead_id)) || []), line]);
  }
  for (const row of rows) row.notes = (notesByLead.get(String(row.lead_id)) || []).join(" | ");
  return { status: 200, business, count: rows.length, csv: buildLeadsCsv(rows, categoryLabels) };
}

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

const LEAD_ROW_SQL = `SELECT la.id AS assignment_id, la.lead_id, la.order_id, la.status AS assignment_status, la.assigned_at,
      l.name, l.first_name, l.last_name, l.email, l.phone, l.category, l.message, l.source, l.city, l.state, l.status AS lead_status, l.submitted_at
    FROM lead_assignments la JOIN leads l ON l.id = la.lead_id`;

async function findBusiness(db, businessId) {
  return db.prepare("SELECT id, email, name, company_name FROM businesses WHERE id=?").bind(businessId).first();
}

async function attachNotes(db, businessId, rows) {
  const notes = (await db.prepare("SELECT lead_id, author, content, created_at FROM lead_notes WHERE business_id=? ORDER BY created_at ASC, id ASC").bind(businessId).all()).results || [];
  const notesByLead = new Map();
  for (const n of notes) {
    const line = `[${String(n.created_at || "").slice(0, 10)}${n.author ? ` ${n.author}` : ""}] ${String(n.content || "").replace(/\s+/g, " ").trim()}`;
    notesByLead.set(String(n.lead_id), [...(notesByLead.get(String(n.lead_id)) || []), line]);
  }
  for (const row of rows) row.notes = (notesByLead.get(String(row.lead_id)) || []).join(" | ");
  return rows;
}

// Full or selected export. Does NOT change which leads count as exported.
export async function exportBusinessLeads(db, businessId, { ids = null, categoryLabels = {} } = {}) {
  const business = await findBusiness(db, businessId);
  if (!business) return { status: 404, error: "Business not found." };
  const leads = (await db.prepare(`${LEAD_ROW_SQL} WHERE la.business_id=? ORDER BY la.assigned_at DESC, la.id DESC`).bind(businessId).all()).results || [];
  const wanted = ids && ids.length ? new Set(ids.map(String)) : null;
  const rows = await attachNotes(db, businessId, wanted ? leads.filter(l => wanted.has(String(l.lead_id))) : leads);
  return { status: 200, business, count: rows.length, csv: buildLeadsCsv(rows, categoryLabels) };
}

// "Export new leads": only leads never exported for this business, then marks them exported.
// The UPDATE claims rows atomically, so a double click or two tabs can't export the same lead twice.
export async function exportNewBusinessLeads(db, businessId, { categoryLabels = {}, now = new Date() } = {}) {
  const business = await findBusiness(db, businessId);
  if (!business) return { status: 404, error: "Business not found." };
  const at = now.toISOString();
  const exportId = (await db.prepare("INSERT INTO lead_exports (business_id, lead_count, created_at) VALUES (?, 0, ?)").bind(businessId, at).run()).meta?.last_row_id;
  await db.prepare("UPDATE lead_assignments SET exported_at=?, export_id=? WHERE business_id=? AND export_id IS NULL").bind(at, exportId, businessId).run();
  const leads = (await db.prepare(`${LEAD_ROW_SQL} WHERE la.business_id=? AND la.export_id=? ORDER BY la.assigned_at ASC, la.id ASC`).bind(businessId, exportId).all()).results || [];
  if (!leads.length) {
    await db.prepare("DELETE FROM lead_exports WHERE id=?").bind(exportId).run();
    return { status: 200, business, count: 0, export_id: null, csv: null };
  }
  await db.prepare("UPDATE lead_exports SET lead_count=? WHERE id=?").bind(leads.length, exportId).run();
  const rows = await attachNotes(db, businessId, leads);
  return { status: 200, business, count: rows.length, export_id: exportId, csv: buildLeadsCsv(rows, categoryLabels) };
}

export async function getLeadExportStatus(db, businessId) {
  const business = await findBusiness(db, businessId);
  if (!business) return { status: 404, error: "Business not found." };
  const assignments = (await db.prepare("SELECT lead_id, exported_at FROM lead_assignments WHERE business_id=?").bind(businessId).all()).results || [];
  const exported = {};
  for (const a of assignments) if (a.exported_at) exported[a.lead_id] = a.exported_at;
  const lastExport = await db.prepare("SELECT id, lead_count, created_at FROM lead_exports WHERE business_id=? AND undone_at IS NULL ORDER BY id DESC LIMIT 1").bind(businessId).first();
  return {
    status: 200,
    total: assignments.length,
    new_count: assignments.filter(a => !a.exported_at).length,
    exported_count: Object.keys(exported).length,
    last_export: lastExport || null,
    exported,
  };
}

// Undo only the most recent export, so a failed download or CRM import can be redone.
export async function undoLeadExport(db, businessId, exportId, now = new Date()) {
  const latest = await db.prepare("SELECT id FROM lead_exports WHERE business_id=? AND undone_at IS NULL ORDER BY id DESC LIMIT 1").bind(businessId).first();
  if (!latest || Number(latest.id) !== Number(exportId)) return { status: 409, error: "Only the most recent export for this business can be undone." };
  const cleared = await db.prepare("UPDATE lead_assignments SET exported_at=NULL, export_id=NULL WHERE business_id=? AND export_id=?").bind(businessId, exportId).run();
  await db.prepare("UPDATE lead_exports SET undone_at=? WHERE id=?").bind(now.toISOString(), exportId).run();
  return { status: 200, success: true, leads_restored: cleared.meta?.changes ?? 0 };
}

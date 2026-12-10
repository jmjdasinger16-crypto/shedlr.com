#!/usr/bin/env node
// Restores one business's deleted leads. Works on Windows, Mac and Linux (needs only Node and wrangler).
//   node scripts/restore-business-leads.mjs snapshot business@email.com old.json   (run while the database is rolled back)
//   node scripts/restore-business-leads.mjs snapshot business@email.com current.json   (run on the live database)
//   node scripts/restore-business-leads.mjs build old.json current.json [--no-notes]  -> writes restore.sql
// "snapshot" only reads from the database. "build" only writes restore.sql.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const DB = process.env.D1_NAME || "shedlr-leads";
const q = v => v === null || v === undefined ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`;

function query(sql) {
  const r = spawnSync(`npx wrangler d1 execute ${DB} --remote --json --command "${sql.replace(/"/g, "'")}"`, { shell: true, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`wrangler failed:\n${r.stdout}\n${r.stderr}`);
  const text = r.stdout.slice(r.stdout.indexOf("["));
  return JSON.parse(text)[0].results || [];
}

const [, , mode, a, b, c] = process.argv;
if (mode === "snapshot") {
  const email = a.toLowerCase().replace(/'/g, "''");
  const biz = query(`SELECT id, email FROM businesses WHERE lower(email)='${email}' LIMIT 1`)[0];
  if (!biz) throw new Error(`No business with email ${a} in this database state.`);
  const snap = {
    taken_at: new Date().toISOString(), business: biz,
    assignments: query(`SELECT * FROM lead_assignments WHERE business_id=${biz.id}`),
    leads: query(`SELECT * FROM leads WHERE id IN (SELECT lead_id FROM lead_assignments WHERE business_id=${biz.id})`),
    notes: query(`SELECT * FROM lead_notes WHERE business_id=${biz.id}`),
    all_lead_ids: query("SELECT id FROM leads").map(x => x.id),
    all_assignment_ids: query("SELECT id FROM lead_assignments").map(x => x.id),
    all_note_ids: query("SELECT id FROM lead_notes").map(x => x.id),
  };
  writeFileSync(b, JSON.stringify(snap));
  console.log(`Saved ${b}: ${snap.assignments.length} assignments, ${snap.leads.length} leads, ${snap.notes.length} notes for business ${biz.id}.`);
} else if (mode === "build") {
  const old = JSON.parse(readFileSync(a, "utf8")), cur = JSON.parse(readFileSync(b, "utf8"));
  if (old.business.id !== cur.business.id) throw new Error("The two snapshots are for different businesses.");
  const liveLeads = new Set(cur.all_lead_ids), liveAsg = new Set(cur.all_assignment_ids), liveNotes = new Set(cur.all_note_ids);
  const missing = old.assignments.filter(x => !liveLeads.has(x.lead_id) && !liveAsg.has(x.id));
  const ids = new Set(missing.map(x => x.lead_id));
  const row = (table, o) => `INSERT OR IGNORE INTO ${table} (${Object.keys(o).join(",")}) VALUES (${Object.values(o).map(q).join(",")});`;
  const out = [`-- Restore deleted leads for business ${old.business.id} (${old.business.email})`];
  for (const l of old.leads) if (ids.has(l.id)) out.push(row("leads", l));
  for (const x of missing) out.push(row("lead_assignments", x));
  let notes = 0;
  if (c !== "--no-notes") for (const n of old.notes) if (ids.has(n.lead_id) && !liveNotes.has(n.id) && missing.some(x => x.id === n.assignment_id)) { out.push(row("lead_notes", n)); notes++; }
  const perOrder = {};
  for (const x of missing) if (x.order_id != null) perOrder[x.order_id] = (perOrder[x.order_id] || 0) + 1;
  for (const [id, n] of Object.entries(perOrder)) out.push(`UPDATE lead_orders SET fulfilled_leads = fulfilled_leads + ${n} WHERE id=${Number(id)};`);
  writeFileSync("restore.sql", out.join("\n") + "\n");
  console.log(`Wrote restore.sql: ${ids.size} leads, ${missing.length} assignments, ${notes} notes.`);
  console.log(`Review it, then run: npx wrangler d1 execute ${DB} --remote --file restore.sql`);
} else {
  console.error("Usage: snapshot EMAIL OUT.json | build OLD.json CURRENT.json [--no-notes]"); process.exit(1);
}

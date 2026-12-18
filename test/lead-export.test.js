const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Miniflare } = require("miniflare");

test("owner can bulk export every lead assigned to a business as CSV", async t => {
  const root = path.resolve(__dirname, "..");
  const mf = new Miniflare({
    modules: true, modulesRoot: root, modulesRules: [{ type: "ESModule", include: ["**/*.js", "**/*.mjs"] }],
    scriptPath: path.join(root, "worker/src/index.js"), compatibilityDate: "2026-04-26",
    d1Databases: { DB: "export-test" },
    bindings: { ADMIN_PASSWORD: "owner-test-only", STAFF_PASSWORD: "staff-test-only", ADMIN_SESSION_SECRET: "owner-test-signing-secret" },
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  for (const statement of fs.readFileSync(path.join(root, "worker/schema.sql"), "utf8").replace(/^\s*--.*$/gm, "").split(";").filter(s => s.trim())) await db.prepare(statement).run();
  const now = new Date().toISOString();
  await db.prepare("INSERT INTO businesses(id,email,company_name,status,created_at,updated_at) VALUES (1,'a@example.com','Acme Roofing','active',?,?),(2,'b@example.com','Other','active',?,?)").bind(now, now, now, now).run();
  // 250 leads for business 1 (above the 200-row detail cap), one for business 2.
  const stmts = [];
  for (let i = 1; i <= 251; i++) {
    stmts.push(db.prepare("INSERT INTO leads(id,name,email,phone,category,message,city,state,status,submitted_at) VALUES (?,?,?,?,'roofing',?,?,'TX','assigned',?)").bind(i, i === 1 ? 'Smith, "Jo"' : `Lead ${i}`, `l${i}@example.com`, "806-555-0100", i === 2 ? "=HYPERLINK(\"x\")" : "Line one\nline two", "Lubbock", now));
    stmts.push(db.prepare("INSERT INTO lead_assignments(lead_id,business_id,assigned_at) VALUES (?,?,?)").bind(i, i === 251 ? 2 : 1, now));
  }
  await db.batch(stmts);
  await db.prepare("INSERT INTO lead_notes(assignment_id,business_id,lead_id,author,content,created_at,updated_at) VALUES (1,1,1,'business','Called, left VM',?,?)").bind(now, now).run();

  const login = async pw => (await mf.dispatchFetch("http://localhost/api/admin/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: pw }) })).headers.get("set-cookie").split(";")[0];
  const get = (url, cookie) => mf.dispatchFetch(`http://localhost${url}`, { headers: cookie ? { Cookie: cookie } : {} });

  assert.equal((await get("/api/admin/businesses/1/leads/export")).status, 401);
  const staff = await login("staff-test-only");
  assert.equal((await get("/api/admin/businesses/1/leads/export", staff)).status, 403);
  const owner = await login("owner-test-only");
  assert.equal((await get("/api/admin/businesses/99/leads/export", owner)).status, 404);

  const res = await get("/api/admin/businesses/1/leads/export", owner);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /^text\/csv/);
  assert.match(res.headers.get("content-disposition"), /attachment; filename="shedlr-leads-acme-roofing-1-\d{4}-\d{2}-\d{2}\.csv"/);
  assert.equal(res.headers.get("x-lead-count"), "250");
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const csv = bytes.subarray(3).toString("utf8");
  assert.ok(csv.startsWith("Lead ID,Name,Email,Phone,Category"));
  assert.equal(csv.trim().split("\r\n").length, 251);
  assert.ok(csv.includes('"Smith, ""Jo"""'));
  assert.ok(csv.includes("'=HYPERLINK"));
  assert.ok(csv.includes("Called, left VM"));
  assert.ok(!csv.includes("l251@example.com"));

  const some = await get("/api/admin/businesses/1/leads/export?ids=1,2,251", owner);
  assert.equal(some.headers.get("x-lead-count"), "2");
});

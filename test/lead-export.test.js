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
  assert.ok(csv.startsWith("First Name,Last Name,Phone,Email,Gender,Date of Birth,Type,Company,Address,City,State,Zip Code,County,Notes,Shedlr Lead ID,Source,Submitted,Assigned\r\n"));
  // Leads saved before the split are divided at the first space.
  assert.ok(csv.includes("\r\nLead,3,806-555-0100,l3@example.com,,,Roofing,,,Lubbock,TX,,,"));
  assert.equal(csv.trim().split("\r\n").length, 251);
  assert.ok(csv.includes('\r\n"Smith,","""Jo""",806-555-0100,l1@example.com'));
  assert.ok(csv.includes("'=HYPERLINK"));
  assert.ok(csv.includes("Called, left VM"));
  assert.ok(!csv.includes("l251@example.com"));

  const some = await get("/api/admin/businesses/1/leads/export?ids=1,2,251", owner);
  assert.equal(some.headers.get("x-lead-count"), "2");

  // VA (staff) entry requires a first and last name; stored parts drive the export.
  const post = (url, body, cookie) => mf.dispatchFetch(`http://localhost${url}`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify(body) });
  const noLast = await post("/api/admin/leads", { first_name: "Maria", last_name: " ", category: "roofing" }, staff);
  assert.equal(noLast.status, 400);
  assert.equal((await noLast.json()).error, "Last name is required.");
  assert.equal((await post("/api/admin/leads", { name: "Cher", category: "roofing" }, staff)).status, 400);
  const created = await (await post("/api/admin/leads", { first_name: "Mary Ann", last_name: "De La Cruz", category: "roofing", email: "mary@example.com", business_id: 1 }, staff)).json();
  const stored = await db.prepare("SELECT name, first_name, last_name FROM leads WHERE id=?").bind(created.lead_id).first();
  assert.deepEqual({ ...stored }, { name: "Mary Ann De La Cruz", first_name: "Mary Ann", last_name: "De La Cruz" });
  const bulk = await (await post("/api/admin/leads/bulk", { default_category: "roofing", leads: [{ first_name: "Ann", last_name: "Lee" }, { first_name: "Solo", last_name: "" }, { name: "Full Name Person" }] }, staff)).json();
  assert.deepEqual(bulk.results.map(r => r.success), [true, false, true]);
  assert.equal(bulk.results[1].error, "Last name is required.");
  const mine = Buffer.from(await (await get(`/api/admin/businesses/1/leads/export?ids=${created.lead_id}`, owner)).arrayBuffer()).subarray(3).toString("utf8");
  assert.ok(mine.includes("\r\nMary Ann,De La Cruz,,mary@example.com,"));
});

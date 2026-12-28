#!/usr/bin/env node
/*
 * End-to-end check of a CallDesk build: starts a throwaway server on a temporary database,
 * runs through sign-in, permissions, import, call logging, export, backup and shutdown,
 * then deletes everything it made. Your real data is never touched: it ignores DATABASE_URL and
 * all RingCentral / AI keys in your .env and uses a temporary local database.
 *
 *   npm test
 *
 * To run the same checks against a throwaway local PostgreSQL (never Supabase):
 *   TEST_DATABASE_URL=postgresql://postgres:pass@localhost:5432/calldesk_test npm test
 */
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "calldesk-test-"));
const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
let passed = 0, failed = 0, server, serverLog = "";
const TEST_PG = String(process.env.TEST_DATABASE_URL || "").trim();
if (TEST_PG && !/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(TEST_PG)) { console.error("TEST_DATABASE_URL must point at a local throwaway database (localhost). The tests delete its CallDesk tables."); process.exit(1); }
// settings that must never leak in from your .env
const ISOLATE = { DATABASE_URL: TEST_PG, DATABASE_SSL: "false", RC_CLIENT_ID: "", RC_CLIENT_SECRET: "", RC_JWT: "", GROQ_API_KEY: "", AI_API_KEY: "", CF_ACCOUNT_ID: "", CF_API_TOKEN: "", RENDER: "", COOKIE_SECURE: "" };
async function resetTestPg() {
  if (!TEST_PG) return;
  const { Client } = require("pg"); const c = new Client({ connectionString: TEST_PG }); await c.connect();
  await c.query("DROP TABLE IF EXISTS rc_calls, calls, contacts, files, sessions, settings, users CASCADE"); await c.end();
}

const ok = (cond, name, extra) => { if (cond) { passed++; console.log("  ✓ " + name); } else { failed++; console.log("  ✗ " + name + (extra ? "  →  " + extra : "")); } };
function client() {
  let cookie = "";
  return async function req(method, p, body, raw) {
    const r = await fetch(BASE + p, { method, headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
    const sc = r.headers.get("set-cookie"); if (sc) cookie = sc.split(";")[0];
    if (raw) return r;
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch (e) {}
    return { status: r.status, json, text, headers: r.headers };
  };
}
async function startServer(env) {
  server = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { PATH: process.env.PATH, PORT: String(PORT), DB_PATH: path.join(TMP, "test.db"), ...ISOLATE, ...env } });
  server.stdout.on("data", d => serverLog += d); server.stderr.on("data", d => serverLog += d);
  for (let i = 0; i < 50; i++) { try { if ((await fetch(BASE + "/healthz")).ok) return; } catch (e) {} await new Promise(r => setTimeout(r, 200)); }
  throw new Error("server didn't start:\n" + serverLog);
}
const stopServer = () => new Promise(res => { if (!server || server.exitCode !== null) return res(server?.exitCode); server.once("exit", code => res(code)); server.kill("SIGTERM"); });

(async () => {
  console.log(`CallDesk test run (Node ${process.version}, ${TEST_PG ? "PostgreSQL" : "local SQLite file"}, port ${PORT})\n`);
  await resetTestPg();

  console.log("Start-up");
  await startServer({ ADMIN_USERNAME: "Boss", ADMIN_PASSWORD: "BossPass#2026", ADMIN_NAME: "Test Admin" });
  ok(/Created admin "boss"/.test(serverLog), "first admin created from ADMIN_USERNAME / ADMIN_PASSWORD (username lower-cased)");
  const anon = client();
  let r = await anon("GET", "/healthz");
  ok(r.status === 200 && r.json?.ok && r.json.db === (TEST_PG ? "postgres" : "sqlite"), `health check /healthz answers (database: ${r.json?.db})`);
  ok(/default-src 'self'/.test(r.headers.get("content-security-policy") || ""), "content security policy header set");
  ok(r.headers.get("x-content-type-options") === "nosniff" && r.headers.get("x-frame-options") === "SAMEORIGIN", "nosniff and frame headers set");
  ok(!r.headers.get("strict-transport-security"), "no HSTS when not on https (local)");
  r = await anon("GET", "/"); ok(r.status === 200 && /<title>CallDesk<\/title>/.test(r.text), "app page served");
  r = await anon("GET", "/app.js"); ok(r.status === 200 && r.text.length > 10000, "app script served");
  r = await anon("GET", "/vendor/xlsx.full.min.js"); ok(r.status === 200 && r.text.length > 100000, "Excel reader (SheetJS) served from /vendor");
  r = await anon("GET", "/some/deep/link"); ok(r.status === 200 && /CallDesk/.test(r.text), "unknown page falls back to the app");
  r = await anon("GET", "/api/nope"); ok(r.status === 404 && r.json, "unknown API route gives JSON 404");
  r = await anon("GET", "/api/setup"); ok(r.status === 404, "old open setup route is gone");

  console.log("\nSign-in");
  r = await anon("GET", "/api/me"); ok(r.status === 401, "signed-out request refused");
  r = await anon("GET", "/api/contacts"); ok(r.status === 401, "contacts need sign-in");
  r = await anon("POST", "/api/auth/login", { username: "boss", password: "wrong-password" }); ok(r.status === 401, "wrong password refused");
  r = await anon("POST", "/api/auth/login", "{bad json"); ok(r.status === 400, "malformed request gives 400, not a crash");
  const admin = client();
  r = await admin("POST", "/api/auth/login", { username: "BOSS", password: "BossPass#2026" });
  ok(r.status === 200 && r.json?.user?.role === "manager", "admin signs in (username not case-sensitive)");
  const sc = r.headers.get("set-cookie") || "";
  ok(/HttpOnly/i.test(sc) && /SameSite=Lax/i.test(sc), "session cookie is HttpOnly and SameSite=Lax");
  const brute = client(); let last;
  for (let i = 0; i < 11; i++) last = await brute("POST", "/api/auth/login", { username: "boss", password: "guess" + i });
  ok(last.status === 429, "repeated wrong passwords are slowed down (429)");

  console.log("\nUsers");
  r = await admin("POST", "/api/users", { name: "Riya Sharma", username: "riya", password: "RiyaPass#1", role: "salesperson" });
  ok(r.status === 200 && r.json?.user?.role === "intern", "admin adds a salesperson");
  r = await admin("POST", "/api/users", { name: "Arjun", username: "arjun", password: "ArjunPass#1", role: "salesperson" });
  const arjunId = r.json?.user?.id;
  r = await admin("POST", "/api/users", { name: "X", username: "riya", password: "whatever1", role: "salesperson" }); ok(r.status === 400, "duplicate username refused");
  r = await admin("POST", "/api/users", { name: "X", username: "has space", password: "whatever1" }); ok(r.status === 400, "username with spaces refused");
  r = await admin("POST", "/api/users", { name: "X", username: "short", password: "1234567" }); ok(r.status === 400, "password under 8 characters refused");
  r = await admin("PATCH", "/api/users/" + r.json?.user?.id, {}); // no-op on missing id
  const riya = client(), arjun = client();
  r = await riya("POST", "/api/auth/login", { username: "riya", password: "RiyaPass#1" }); ok(r.status === 200, "salesperson signs in");
  await arjun("POST", "/api/auth/login", { username: "arjun", password: "ArjunPass#1" });

  console.log("\nPermissions");
  for (const [m, p, b] of [["GET", "/api/team"], ["GET", "/api/users"], ["POST", "/api/users", { name: "a", username: "abc", password: "abcdefgh" }], ["PUT", "/api/settings", { target: 5 }], ["GET", "/api/backup"], ["GET", "/api/rc/status"]]) {
    r = await riya(m, p, b); ok(r.status === 403, `salesperson can't ${m} ${p}`);
  }

  console.log("\nImport and calls");
  r = await riya("POST", "/api/files", { name: "Dec leads", campaign: "Diwali offer", rows: [
    { name: "Rahul Mehta", company: "Mehta Traders", phone: "+91 98220 10000", city: "Pune", priority: true, extra: { GST: "27AAB" } },
    { name: "=HYPERLINK(\"http://evil\")", company: "Formula Co", phone: "98220-10001", lastCalled: "2099-01-01T10:00:00.000Z" },
    { name: "<img src=x onerror=alert(1)>", company: "Script Co", phone: "1", lastCalled: "2026-11-20T06:34:00.000Z" }] });
  ok(r.status === 200 && r.json?.added === 3, "salesperson imports 3 contacts");
  r = await riya("GET", "/api/contacts"); const contacts = r.json?.contacts || [];
  ok(contacts.length === 3 && contacts[0].extra?.GST === "27AAB", "contacts listed with extra columns kept");
  const rahul = contacts.find(c => c.name === "Rahul Mehta");
  ok(rahul.priority === true && contacts.filter(c => c.priority).length === 1, "high priority flag kept from the import");
  r = await riya("GET", "/api/files"); ok(r.json.files[0].campaign === "Diwali offer", "campaign name saved with the file");
  const formula = contacts.find(c => c.company === "Formula Co");
  r = await riya("PATCH", `/api/contacts/${formula.id}`, { priority: true }); ok(r.status === 200 && r.json.contact.priority === true, "salesperson marks a contact high priority");
  r = await riya("PATCH", `/api/contacts/${formula.id}`, { priority: "yes" }); ok(r.status === 400, "priority must be true or false");
  r = await arjun("PATCH", `/api/contacts/${formula.id}`, { priority: false }); ok(r.status === 404, "another salesperson can't change Riya's priorities");
  r = await admin("PATCH", `/api/contacts/${formula.id}`, { priority: false }); ok(r.status === 200 && r.json.contact.priority === false, "admin can change a salesperson's priorities");
  r = await arjun("PATCH", `/api/files/${rahul.file}`, { campaign: "Hijack" }); ok(r.status === 404, "another salesperson can't rename Riya's campaign");
  r = await riya("PATCH", `/api/files/${rahul.file}`, { campaign: "Diwali offer · Pune" }); ok(r.status === 200, "salesperson renames her campaign");
  const script = contacts.find(c => c.company === "Script Co");
  ok(script.calledBefore === "2026-11-20T06:34:00.000Z" && script.lastCallAt === script.calledBefore && script.attempts === 0, "last-called date from the import is kept and shown as the last call");
  ok(formula.calledBefore === "", "a last-called date in the future is ignored");
  r = await riya("POST", `/api/contacts/${script.id}/calls`, { s: "Connected", x: "Call back", f: "2030-03-01" });
  const newest = r.json.contact.lastCallAt;
  ok(r.status === 200 && newest > script.calledBefore, "a new call becomes the last call");
  const earlier = new Date(Date.now() - 3 * 864e5).toISOString();
  r = await riya("POST", `/api/contacts/${script.id}/calls`, { s: "Not answered", f: "2030-01-01", at: earlier });
  ok(r.status === 200 && r.json.contact.calls[0].at === earlier && r.json.contact.calls.length === 2, "salesperson logs an earlier call at the date and time she picks");
  ok(r.json.contact.lastCallAt === newest && r.json.contact.followUp === "2030-03-01" && r.json.contact.attempts === 2, "an earlier call goes into the history without changing the newest call's follow-up");
  r = await riya("POST", `/api/contacts/${script.id}/calls`, { s: "Busy", at: new Date(Date.now() + 864e5).toISOString() }); ok(r.status === 400, "a call time in the future is refused");
  r = await riya("POST", `/api/contacts/${script.id}/calls`, { s: "Busy", at: "yesterday-ish" }); ok(r.status === 400, "a call time that isn't a date is refused");
  r = await riya("POST", `/api/contacts/${rahul.id}/calls`, { s: "Teleported" }); ok(r.status === 400, "unknown call status refused");
  r = await riya("POST", `/api/contacts/${rahul.id}/calls`, { s: "Connected", w: "Decision maker", i: "Hot", x: "Send quotation", req: "200 units", v: 45000, n: "Wants price list", f: "2030-01-15" });
  ok(r.status === 200 && r.json?.contact?.attempts === 1 && r.json.contact.interest === "Hot" && r.json.contact.value === 45000, "salesperson logs a call (interest, value saved)");
  r = await riya("POST", `/api/contacts/${rahul.id}/calls`, { s: "Connected", x: "Deal closed", f: "2030-02-01" });
  ok(r.json?.contact?.next === "Deal closed" && r.json.contact.followUp === "", "closing a deal clears the follow-up");
  r = await arjun("POST", `/api/contacts/${rahul.id}/calls`, { s: "Busy" }); ok(r.status === 404, "another salesperson can't log calls on Riya's contact");
  r = await arjun("DELETE", `/api/contacts/${rahul.id}`); ok(r.status === 404, "another salesperson can't delete Riya's contact");
  r = await arjun("GET", "/api/contacts?intern=" + encodeURIComponent(contacts[0].owner)); ok(r.status === 200 && r.json.contacts.length === 0, "?intern= is ignored for salespeople (they only see their own)");
  r = await admin("GET", "/api/team"); ok(r.status === 200 && r.json.interns.length === 2 && r.json.contacts.length === 3, "admin sees all salespeople and contacts");

  console.log("\nExport, delete, settings");
  r = await riya("GET", "/api/export");
  ok(r.status === 200 && /text\/csv/.test(r.headers.get("content-type")), "CSV export downloads");
  ok(r.text.includes("'=HYPERLINK") && !/(^|,)=HYPERLINK/m.test(r.text), "spreadsheet formulas in names are neutralised in the CSV");
  { const ln = r.text.replace(/^\uFEFF/, "").split("\r\n"); ok(ln[0].startsWith("Campaign,Priority,Name") && ln.some(l => l.startsWith("Diwali offer · Pune,High,Rahul Mehta")), "CSV has campaign and priority columns"); }
  ok(/"\d{1,2} [A-Z][a-z]{2} 20\d\d, \d{1,2}:\d{2}\s?[ap]m"/i.test(r.text) && !/,20\d\d-\d\d-\d\dT/.test(r.text), "CSV shows the last call as a readable date and time");
  const scriptCo = contacts.find(c => c.company === "Script Co");
  r = await riya("DELETE", `/api/contacts/${scriptCo.id}`); ok(r.status === 200, "salesperson deletes her own contact");
  r = await riya("GET", "/api/files"); ok(r.json.files[0].count === 2, "file count updated after delete");
  r = await admin("PUT", "/api/settings", { target: 55, roleLabel: "Sales executive", roleLabelPlural: "Sales executives" });
  ok(r.json?.target === 55 && r.json.roleLabel === "Sales executive", "admin changes target and team label");
  r = await riya("GET", "/api/settings"); ok(r.json?.roleLabel === "Sales executive", "salesperson sees the new label");
  r = await anon("GET", "/api/features"); ok(r.status === 401, "features need sign-in");
  r = await riya("GET", "/api/features"); ok(r.json?.ringcentral === false, "RingCentral off when not configured");
  r = await riya("GET", "/api/rc/unmatched"); ok(r.status === 200 && Array.isArray(r.json.calls), "recordings list works with RingCentral off");

  console.log("\nAccounts");
  r = await riya("POST", "/api/auth/password", { current: "nope", next: "NewRiyaPass#2" }); ok(r.status === 400, "password change needs the current password");
  r = await riya("POST", "/api/auth/password", { current: "RiyaPass#1", next: "NewRiyaPass#2" }); ok(r.status === 200, "salesperson changes her password");
  r = await riya("PATCH", "/api/me", { name: "Riya S." }); ok(r.json?.user?.name === "Riya S.", "salesperson changes her name");
  r = await admin("PATCH", "/api/users/" + arjunId, { active: false }); ok(r.status === 200, "admin switches off an account");
  r = await arjun("GET", "/api/contacts"); ok(r.status === 401, "switched-off user is signed out straight away");
  r = await client()("POST", "/api/auth/login", { username: "arjun", password: "ArjunPass#1" }); ok(r.status === 403, "switched-off user can't sign in");
  const me = (await admin("GET", "/api/me")).json.user;
  r = await admin("PATCH", "/api/users/" + me.id, { active: false }); ok(r.status === 400, "admin can't switch off their own account");
  r = await admin("DELETE", "/api/users/" + me.id); ok(r.status === 400, "admin can't remove themselves");

  console.log("\nBackup and restore");
  const br = await admin("GET", "/api/backup");
  const bk = br.json;
  ok(br.status === 200 && bk?.app === "CallDesk" && /attachment/.test(br.headers.get("content-disposition") || ""), "admin downloads a backup file");
  ok(bk?.tables?.users?.length === 3 && bk.tables.calls.length === 2 && bk.tables.contacts.length === 2, "backup contains users, contacts and calls");
  ok(!("sessions" in (bk?.tables || {})), "backup contains no sign-in sessions");
  // restore it into a brand-new local database with the restore script
  const bf = path.join(TMP, "backup.json"); fs.writeFileSync(bf, JSON.stringify(bk));
  const rdb = path.join(TMP, "restored.db");
  const out = require("child_process").spawnSync(process.execPath, ["scripts/restore.js", bf], { cwd: ROOT, encoding: "utf8", env: { PATH: process.env.PATH, ...ISOLATE, DATABASE_URL: "", DB_PATH: rdb } });
  ok(out.status === 0 && /Restored: 3 users/.test(out.stdout), "restore script loads the backup into an empty database", (out.stdout + out.stderr).slice(-300));
  const Database = require("better-sqlite3"); const chk = new Database(rdb, { readonly: true });
  ok(chk.prepare("SELECT COUNT(*) n FROM calls").get().n === 2 && chk.prepare("SELECT value FROM settings WHERE key='roleLabel'").get()?.value === "Sales executive", "restored database has the same calls and settings");
  chk.close();
  const again2 = require("child_process").spawnSync(process.execPath, ["scripts/restore.js", bf], { cwd: ROOT, encoding: "utf8", env: { PATH: process.env.PATH, ...ISOLATE, DATABASE_URL: "", DB_PATH: rdb } });
  ok(again2.status === 1 && /--force/.test(again2.stderr), "restore refuses to overwrite a database that already has data (unless --force)");

  const noDb = require("child_process").spawnSync(process.execPath, ["server.js"], { cwd: ROOT, encoding: "utf8", timeout: 15000, env: { PATH: process.env.PATH, ...ISOLATE, DATABASE_URL: "", RENDER: "true", PORT: String(PORT + 7), DB_PATH: path.join(TMP, "render-nodb.db") } });
  ok(noDb.status === 1 && /DATABASE_URL is not set/.test(noDb.stderr) && !fs.existsSync(path.join(TMP, "render-nodb.db")), "on Render without DATABASE_URL it stops with a clear message instead of using a temporary file");

  console.log("\nRestart and shutdown");
  let code = await stopServer();
  ok(code === 0 && /SIGTERM received/.test(serverLog), "stops cleanly on SIGTERM (what Render sends before a deploy)");
  serverLog = "";
  await startServer({ ADMIN_USERNAME: "boss", ADMIN_PASSWORD: "SomethingElse#9", COOKIE_SECURE: "true" });
  ok(!/Created admin/.test(serverLog), "restart doesn't recreate or overwrite the admin");
  const again = client();
  r = await again("POST", "/api/auth/login", { username: "boss", password: "BossPass#2026" }); ok(r.status === 200, "data and admin password kept after restart");
  ok(/;\s*Secure/i.test(r.headers.get("set-cookie") || ""), "COOKIE_SECURE=true marks the cookie Secure");
  r = await anon("GET", "/healthz"); ok(!!r.headers.get("strict-transport-security"), "HSTS header sent when COOKIE_SECURE=true");
  r = await again("GET", "/api/contacts?intern=" + me.id); ok(r.status === 200, "admin can open any user's sheet");
  code = await stopServer();
  ok(code === 0, "second shutdown clean");

  console.log(`\n${failed ? "FAILED" : "PASSED"}: ${passed} passed, ${failed} failed`);
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})().catch(async e => { console.error("\nTest run crashed:", e.message, "\n--- server log ---\n" + serverLog); await stopServer(); fs.rmSync(TMP, { recursive: true, force: true }); process.exit(1); });

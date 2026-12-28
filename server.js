const path = require("path");
const crypto = require("crypto");

require("./src/env");
const express = require("express");
const cookieParser = require("cookie-parser");
const bcrypt = require("bcryptjs");
// On Render, refuse to start without Supabase, so data never goes to a file Render deletes
if (process.env.RENDER === "true" && !process.env.DATABASE_URL && process.env.ALLOW_LOCAL_DB !== "true") {
  console.error("DATABASE_URL is not set. On Render, CallDesk needs your Supabase connection string, or it would keep data in a file that Render deletes on every deploy.\n" +
    "Fix: Render > your service > Environment > add DATABASE_URL = Supabase \"Session pooler\" connection string (port 5432), then Save and deploy. See DEPLOY.md, Step 2.");
  process.exit(1);
}
const db = require("./src/db");

const PORT = Number(process.env.PORT) || 3000;
const ON_RENDER = process.env.RENDER === "true";
// HTTPS-only cookies: on by default on Render (always HTTPS), otherwise set COOKIE_SECURE=true
const COOKIE_SECURE = process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === "true" : ON_RENDER;
const SESSION_DAYS = Number(process.env.SESSION_DAYS) || 30;
const COOKIE = "cd_session";

/* ---------- constants shared with the app ---------- */
const STATUS = ["Connected", "Not answered", "Busy", "Switched off", "Call back later", "Wrong number"];
const SPOKE = ["Decision maker", "Staff / receptionist", "Wrong person"];
const INTEREST = ["Hot", "Warm", "Cold"];
const NEXT = ["Send quotation", "Meeting booked", "Call back", "Deal closed", "Not interested"];
const OBJ = ["Price too high", "Has a supplier", "No need now", "Needs approval", "Budget later", "Other"];

const id = () => crypto.randomBytes(12).toString("base64url");
const now = () => new Date().toISOString();
const str = (v, max) => String(v ?? "").trim().slice(0, max);
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v);
const oneOf = (v, list) => (list.includes(v) ? v : "");
// async route handlers: send any database error to the error handler instead of crashing
const h = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const app = express();
let rc = null; // RingCentral module, set up below
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(express.json({ limit: "25mb" }));
app.use(cookieParser());
const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com", "img-src 'self' data:", "media-src 'self'", "connect-src 'self'",
  "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'self'",
].join("; ");
app.use((req, res, next) => {
  res.set("X-Content-Type-Options", "nosniff");
  res.set("X-Frame-Options", "SAMEORIGIN");
  res.set("Referrer-Policy", "same-origin");
  res.set("Content-Security-Policy", CSP);
  res.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (COOKIE_SECURE) res.set("Strict-Transport-Security", "max-age=15552000");
  if (req.path.startsWith("/api/")) res.set("Cache-Control", "no-store");
  next();
});

/* ---------- auth ---------- */
const userByEmail = e => db.get("SELECT * FROM users WHERE email = ?", [e]);
const userById = i => db.get("SELECT * FROM users WHERE id = ?", [i]);
const countUsers = async () => (await db.get("SELECT COUNT(*) AS n FROM users")).n;
const countManagers = async () => (await db.get("SELECT COUNT(*) AS n FROM users WHERE role = 'manager' AND active = 1")).n;
const touch = uid => db.run("UPDATE users SET last_active = ? WHERE id = ?", [now(), uid]);
const publicUser = u => ({ id: u.id, name: u.name, username: u.email, email: u.email, role: u.role, active: !!u.active, createdAt: u.created_at, lastActive: u.last_active, rcExtensionId: u.rc_extension_id || "" });

async function startSession(res, user) {
  const token = crypto.randomBytes(32).toString("base64url");
  const exp = new Date(Date.now() + SESSION_DAYS * 864e5);
  await db.run("INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?,?,?,?)", [token, user.id, now(), exp.toISOString()]);
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: "lax", secure: COOKIE_SECURE, expires: exp, path: "/" });
}

const lastTouch = new Map();
const auth = h(async (req, res, next) => {
  const token = req.cookies[COOKIE];
  const s = token && await db.get("SELECT * FROM sessions WHERE token = ? AND expires_at > ?", [token, now()]);
  const u = s && await userById(s.user_id);
  if (!u || !u.active) return res.status(401).json({ error: "Please sign in." });
  req.user = u;
  const t = Date.now();
  if (t - (lastTouch.get(u.id) || 0) > 60000) { lastTouch.set(u.id, t); touch(u.id).catch(() => {}); }
  next();
});
const managerOnly = (req, res, next) => (req.user.role === "manager" ? next() : res.status(403).json({ error: "Admins only." }));
// Roles: "manager" in the database = Admin on screen; "intern" = Salesperson. The API accepts either word.
const roleIn = r => (r === "admin" || r === "manager" ? "manager" : "intern");
// Sign-in name: a username or an email address
const LOGIN_RE = /^[A-Za-z0-9._@+-]{3,120}$/;
const cleanLogin = v => str(v, 120).toLowerCase();

// simple login throttle: 10 failed attempts per username+IP per 15 minutes
const fails = new Map();
setInterval(() => { const cut = Date.now() - 15 * 60000; for (const [k, v] of fails) if (v.t < cut) fails.delete(k); }, 5 * 60000).unref();
const failKey = req => (req.ip || "") + "|" + String(req.body?.username || req.body?.email || "").toLowerCase();

app.post("/api/auth/login", h(async (req, res) => {
  const key = failKey(req), f = fails.get(key);
  if (f && f.n >= 10 && Date.now() - f.t < 15 * 60000) return res.status(429).json({ error: "Too many attempts. Try again in 15 minutes." });
  const u = await userByEmail(cleanLogin(req.body.username ?? req.body.email));
  if (!u || !(await bcrypt.compare(String(req.body.password || ""), u.pass_hash))) {
    fails.set(key, { n: (f && Date.now() - f.t < 15 * 60000 ? f.n : 0) + 1, t: Date.now() });
    return res.status(401).json({ error: "Wrong username or password." });
  }
  if (!u.active) return res.status(403).json({ error: "This account is switched off. Ask your admin." });
  fails.delete(key);
  await startSession(res, u);
  await touch(u.id);
  res.json({ user: publicUser(u) });
}));
app.post("/api/auth/logout", h(async (req, res) => {
  const token = req.cookies[COOKIE];
  if (token) await db.run("DELETE FROM sessions WHERE token = ?", [token]);
  res.clearCookie(COOKIE, { path: "/" });
  res.json({ ok: true });
}));
app.get("/api/me", auth, (req, res) => res.json({ user: publicUser(req.user) }));
app.patch("/api/me", auth, h(async (req, res) => {
  const name = str(req.body.name, 80);
  if (!name) return res.status(400).json({ error: "Enter your name." });
  await db.run("UPDATE users SET name = ? WHERE id = ?", [name, req.user.id]);
  res.json({ user: publicUser(await userById(req.user.id)) });
}));
app.post("/api/auth/password", auth, h(async (req, res) => {
  const cur = String(req.body.current || ""), nx = String(req.body.next || "");
  if (!(await bcrypt.compare(cur, req.user.pass_hash))) return res.status(400).json({ error: "Your current password is wrong." });
  if (nx.length < 8) return res.status(400).json({ error: "New password must be at least 8 characters." });
  await db.run("UPDATE users SET pass_hash = ? WHERE id = ?", [await bcrypt.hash(nx, 10), req.user.id]);
  await db.run("DELETE FROM sessions WHERE user_id = ? AND token != ?", [req.user.id, req.cookies[COOKIE]]);
  res.json({ ok: true });
}));

/* ---------- settings ---------- */
const getSettings = async () => {
  const s = Object.fromEntries((await db.all("SELECT key, value FROM settings")).map(r => [r.key, r.value]));
  return { target: Number(s.target) || 40, roleLabel: s.roleLabel || "Salesperson", roleLabelPlural: s.roleLabelPlural || "Salespeople" };
};
const putSetting = (k, v) => db.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [k, String(v)]);
app.get("/api/settings", auth, h(async (req, res) => res.json(await getSettings())));
app.put("/api/settings", auth, managerOnly, h(async (req, res) => {
  const b = req.body || {};
  if (b.target !== undefined) await putSetting("target", Math.max(1, Math.min(500, parseInt(b.target, 10) || 40)));
  if (b.roleLabel !== undefined) {
    const one = str(b.roleLabel, 30), many = str(b.roleLabelPlural, 30);
    if (!one) return res.status(400).json({ error: "Enter what you call your team members." });
    await putSetting("roleLabel", one);
    await putSetting("roleLabelPlural", many || one + "s");
  }
  res.json(await getSettings());
}));

/* ---------- contacts ---------- */
// a past date-time sent by the browser: ISO, not in the future (5 min grace for clock drift), not before 2000
function pastTime(v) {
  if (typeof v !== "string" || v.length > 40) return "";
  const t = Date.parse(v);
  if (!Number.isFinite(t) || t > Date.now() + 5 * 60e3 || t < Date.UTC(2000, 0, 1)) return "";
  return new Date(Math.min(t, Date.now())).toISOString();
}
const APP_TZ = (() => { const z = process.env.APP_TIMEZONE || "Asia/Kolkata"; try { new Intl.DateTimeFormat("en-IN", { timeZone: z }); return z; } catch (e) { return "Asia/Kolkata"; } })();
// "28 Dec 2026, 12:04 pm" in the team's time zone; a date-only entry (midnight) shows just the date
function fmtWhen(iso) {
  if (!iso) return "";
  const d = new Date(iso), hm = new Intl.DateTimeFormat("en-GB", { timeZone: APP_TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  return new Intl.DateTimeFormat("en-IN", { timeZone: APP_TZ, day: "numeric", month: "short", year: "numeric", ...(hm === "00:00" ? {} : { hour: "numeric", minute: "2-digit" }) }).format(d);
}

async function loadContacts(userIds, onlyId) {
  if (!userIds.length) return [];
  const ph = userIds.map(() => "?").join(",");
  const rows = onlyId ? await db.all("SELECT * FROM contacts WHERE id = ?", [onlyId])
    : await db.all(`SELECT * FROM contacts WHERE user_id IN (${ph}) ORDER BY file_id, row`, userIds);
  const calls = onlyId ? await db.all("SELECT * FROM calls WHERE contact_id = ? ORDER BY at", [onlyId])
    : await db.all(`SELECT * FROM calls WHERE user_id IN (${ph}) ORDER BY at`, userIds);
  const byC = new Map();
  for (const c of calls) {
    if (!byC.has(c.contact_id)) byC.set(c.contact_id, []);
    byC.get(c.contact_id).push({ id: c.id, s: c.s, w: c.w, i: c.i, x: c.x, req: c.req, v: c.v, obj: c.obj, n: c.n, f: c.f, at: c.at, by: c.user_id });
  }
  const recs = rc ? await rc.recordingsFor(userIds, onlyId) : new Map();
  return rows.map(r => ({ ...shapeContact(r, byC.get(r.id) || []), recs: recs.get(r.id) || [] }));
}
function shapeContact(r, calls) {
  let extra = {};
  try { extra = JSON.parse(r.extra || "{}"); } catch (e) {}
  return { id: r.id, owner: r.user_id, file: r.file_id, row: r.row, name: r.name, company: r.company, phone: r.phone, city: r.city, extra,
    priority: !!r.priority, attempts: r.attempts, interest: r.interest, next: r.next, followUp: r.follow_up, value: r.value, objection: r.objection,
    createdAt: r.created_at, calls, last: calls[calls.length - 1] || null, calledBefore: r.last_called_at || "",
    lastCallAt: [calls.length ? calls[calls.length - 1].at : "", r.last_called_at || ""].sort().pop() };
}
async function loadFiles(userIds) {
  if (!userIds.length) return [];
  const ph = userIds.map(() => "?").join(",");
  return (await db.all(`SELECT * FROM files WHERE user_id IN (${ph}) ORDER BY created_at DESC`, userIds))
    .map(f => ({ id: f.id, owner: f.user_id, name: f.name, campaign: f.campaign || f.name, count: f.count, at: f.created_at }));
}
// whose data a request may read: salespeople their own, managers anyone's via ?intern=  (role "intern" = salesperson)
async function targetUser(req, res) {
  if (req.user.role === "manager" && req.query.intern) {
    const u = await userById(String(req.query.intern));
    if (!u) { res.status(404).json({ error: "No such person." }); return null; }
    return u.id;
  }
  return req.user.id;
}

app.get("/api/contacts", auth, h(async (req, res) => { const uid = await targetUser(req, res); if (uid) res.json({ contacts: await loadContacts([uid]) }); }));
app.get("/api/files", auth, h(async (req, res) => { const uid = await targetUser(req, res); if (uid) res.json({ files: await loadFiles([uid]) }); }));

app.post("/api/files", auth, h(async (req, res) => {
  const name = str(req.body.name, 120) || "Contacts";
  const campaign = str(req.body.campaign, 120) || name;
  const rows = Array.isArray(req.body.rows) ? req.body.rows.slice(0, 20000) : [];
  if (!rows.length) return res.status(400).json({ error: "The file has no rows." });
  const fid = id(), t = now();
  const values = rows.map((r, i) => {
    const extra = {};
    if (r && typeof r.extra === "object") for (const [k, v] of Object.entries(r.extra).slice(0, 60)) { const val = str(v, 500); if (val) extra[str(k, 80)] = val; }
    return [id(), req.user.id, fid, i, str(r?.name, 200), str(r?.company, 200), str(r?.phone, 60), str(r?.city, 120), JSON.stringify(extra), r?.priority === true ? 1 : 0, pastTime(r?.lastCalled), t];
  });
  await db.tx(async tx => {
    await tx.run("INSERT INTO files (id,user_id,name,campaign,count,created_at) VALUES (?,?,?,?,?,?)", [fid, req.user.id, name, campaign, rows.length, t]);
    await db.insertMany("contacts", ["id", "user_id", "file_id", "row", "name", "company", "phone", "city", "extra", "priority", "last_called_at", "created_at"], values, tx);
  });
  res.json({ file: { id: fid, name, campaign, count: rows.length, at: t }, added: rows.length });
}));

// rename a file's campaign (its owner, or an admin)
app.patch("/api/files/:id", auth, h(async (req, res) => {
  const f = await db.get("SELECT * FROM files WHERE id = ?", [req.params.id]);
  if (!f || (f.user_id !== req.user.id && req.user.role !== "manager")) return res.status(404).json({ error: "File not found." });
  const campaign = str(req.body?.campaign, 120);
  if (!campaign) return res.status(400).json({ error: "Enter a campaign name." });
  await db.run("UPDATE files SET campaign = ? WHERE id = ?", [campaign, f.id]);
  res.json({ ok: true, campaign });
}));

// mark or unmark a contact as high priority (its owner, or an admin)
app.patch("/api/contacts/:id", auth, h(async (req, res) => {
  const c = await db.get("SELECT * FROM contacts WHERE id = ?", [req.params.id]);
  if (!c || (c.user_id !== req.user.id && req.user.role !== "manager")) return res.status(404).json({ error: "Contact not found." });
  if (typeof req.body?.priority !== "boolean") return res.status(400).json({ error: "Nothing to change." });
  await db.run("UPDATE contacts SET priority = ? WHERE id = ?", [req.body.priority ? 1 : 0, c.id]);
  res.json({ contact: (await loadContacts([c.user_id], c.id))[0] });
}));

app.delete("/api/files/:id", auth, h(async (req, res) => {
  const f = await db.get("SELECT * FROM files WHERE id = ?", [req.params.id]);
  if (!f || (f.user_id !== req.user.id && req.user.role !== "manager")) return res.status(404).json({ error: "File not found." });
  await db.run("DELETE FROM files WHERE id = ?", [f.id]); // contacts and calls go with it (cascade)
  res.json({ ok: true });
}));

app.delete("/api/contacts/:id", auth, h(async (req, res) => {
  const c = await db.get("SELECT * FROM contacts WHERE id = ?", [req.params.id]);
  if (!c || (c.user_id !== req.user.id && req.user.role !== "manager")) return res.status(404).json({ error: "Contact not found." });
  await db.tx(async tx => {
    await tx.run("DELETE FROM contacts WHERE id = ?", [c.id]); // its calls go with it
    await tx.run("UPDATE files SET count = (SELECT COUNT(*) FROM contacts WHERE file_id = ?) WHERE id = ?", [c.file_id, c.file_id]);
  });
  res.json({ ok: true });
}));

app.post("/api/contacts/:id/calls", auth, h(async (req, res) => {
  const c = await db.get("SELECT * FROM contacts WHERE id = ?", [req.params.id]);
  if (!c || c.user_id !== req.user.id) return res.status(404).json({ error: "Contact not found." });
  const b = req.body || {};
  const s = oneOf(b.s, STATUS);
  if (!s) return res.status(400).json({ error: "Choose how the call went." });
  const conn = s === "Connected";
  const x = conn ? oneOf(b.x, NEXT) : "";
  const final = x === "Deal closed" || x === "Not interested" || s === "Wrong number";
  const call = {
    id: id(), contact_id: c.id, user_id: req.user.id, s,
    w: conn ? oneOf(b.w, SPOKE) : "", i: conn ? oneOf(b.i, INTEREST) : "", x,
    req: conn ? str(b.req, 300) : "", v: conn ? Math.max(0, Math.min(1e12, Number(b.v) || 0)) : 0,
    obj: conn ? oneOf(b.obj, OBJ) : "", n: str(b.n, 2000), f: !final && isDate(b.f) ? b.f : "", at: now(),
  };
  // a call that happened earlier: the salesperson picks its date and time
  if (b.at != null && b.at !== "") {
    const at = pastTime(b.at);
    if (!at) return res.status(400).json({ error: "Pick a date and time that isn't in the future." });
    call.at = at;
  }
  const latest = await db.get("SELECT MAX(at) AS at FROM calls WHERE contact_id = ?", [c.id]);
  // an older call goes into the history, but doesn't replace what the newest call says about follow-up and interest
  const isLatest = !latest?.at || call.at >= latest.at;
  await db.tx(async tx => {
    await tx.run("INSERT INTO calls (id,contact_id,user_id,s,w,i,x,req,v,obj,n,f,at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [call.id, call.contact_id, call.user_id, call.s, call.w, call.i, call.x, call.req, call.v, call.obj, call.n, call.f, call.at]);
    // attempts is counted by the database, so two quick saves can't overwrite each other's count
    if (isLatest) await tx.run("UPDATE contacts SET attempts = attempts + 1, follow_up = ?, interest = ?, next = ?, value = ?, objection = ? WHERE id = ?",
      [call.f, call.i || c.interest, call.x || (s === "Wrong number" ? "" : c.next), call.v || c.value, call.obj || c.objection, c.id]);
    else await tx.run("UPDATE contacts SET attempts = attempts + 1 WHERE id = ?", [c.id]);
  });
  if (rc) await rc.onCallLogged(call).catch(e => console.error("[ringcentral] link after call:", e.message));
  res.json({ contact: (await loadContacts([req.user.id], c.id))[0] });
}));

/* ---------- manager: team ---------- */
app.get("/api/team", auth, managerOnly, h(async (req, res) => {
  const interns = (await db.all("SELECT * FROM users WHERE role = 'intern' ORDER BY last_active DESC NULLS LAST")).map(publicUser);
  const ids = interns.map(u => u.id);
  res.json({ interns, contacts: await loadContacts(ids), files: await loadFiles(ids) });
}));

app.get("/api/users", auth, managerOnly, h(async (req, res) => res.json({ users: (await db.all("SELECT * FROM users ORDER BY role, name")).map(publicUser) })));
app.post("/api/users", auth, managerOnly, h(async (req, res) => {
  const name = str(req.body.name, 80), email = cleanLogin(req.body.username ?? req.body.email), pw = String(req.body.password || "");
  const role = roleIn(req.body.role);
  if (!name) return res.status(400).json({ error: "Enter their name." });
  if (!LOGIN_RE.test(email)) return res.status(400).json({ error: "Username must be 3+ characters: letters, numbers, . _ - @ only, no spaces." });
  if (pw.length < 8) return res.status(400).json({ error: "Password must be at least 8 characters." });
  if (await userByEmail(email)) return res.status(400).json({ error: "That username is already taken." });
  const uid = id();
  await db.run("INSERT INTO users (id,name,email,pass_hash,role,created_at) VALUES (?,?,?,?,?,?)", [uid, name, email, await bcrypt.hash(pw, 10), role, now()]);
  res.json({ user: publicUser(await userById(uid)) });
}));
app.patch("/api/users/:id", auth, managerOnly, h(async (req, res) => {
  const u = await userById(req.params.id);
  if (!u) return res.status(404).json({ error: "No such person." });
  const b = req.body || {};
  if (b.active === false && u.id === req.user.id) return res.status(400).json({ error: "You can't switch off your own account." });
  if (b.active === false && u.role === "manager" && (await countManagers()) <= 1) return res.status(400).json({ error: "Keep at least one active admin." });
  if (b.password !== undefined && String(b.password).length < 8) return res.status(400).json({ error: "Password must be at least 8 characters." });
  if (b.name !== undefined) { const n = str(b.name, 80); if (n) await db.run("UPDATE users SET name = ? WHERE id = ?", [n, u.id]); }
  if (b.active !== undefined) {
    await db.run("UPDATE users SET active = ? WHERE id = ?", [b.active ? 1 : 0, u.id]);
    if (!b.active) await db.run("DELETE FROM sessions WHERE user_id = ?", [u.id]);
  }
  if (b.password !== undefined) {
    await db.run("UPDATE users SET pass_hash = ? WHERE id = ?", [await bcrypt.hash(String(b.password), 10), u.id]);
    await db.run("DELETE FROM sessions WHERE user_id = ?", [u.id]);
  }
  res.json({ user: publicUser(await userById(u.id)) });
}));
app.delete("/api/users/:id", auth, managerOnly, h(async (req, res) => {
  const u = await userById(req.params.id);
  if (!u) return res.status(404).json({ error: "No such person." });
  if (u.id === req.user.id) return res.status(400).json({ error: "You can't remove yourself." });
  if (u.role === "manager" && u.active && (await countManagers()) <= 1) return res.status(400).json({ error: "Keep at least one active admin." });
  await db.run("DELETE FROM users WHERE id = ?", [u.id]); // their files, contacts and calls go with them
  res.json({ ok: true });
}));

/* ---------- CSV export ---------- */
app.get("/api/export", auth, h(async (req, res) => {
  const uid = await targetUser(req, res); if (!uid) return;
  const owner = await userById(uid);
  const cell = v => { let s = String(v ?? ""); if (/^[=+\-@]/.test(s)) s = "'" + s; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const campaignOf = new Map((await loadFiles([uid])).map(f => [f.id, f.campaign]));
  const head = ["Campaign", "Priority", "Name", "Company", "Phone", "City", "Status", "Interest", "Next step", "Expected value", "Follow-up", "Calls", "Last call", "Last note", (await getSettings()).roleLabel];
  const lines = [head.join(",")];
  for (const c of await loadContacts([uid])) {
    const l = c.last;
    const status = !c.attempts ? (c.calledBefore ? "Called before" : "Not called") : l.s === "Connected" ? (c.next || "Connected") : l.s;
    lines.push([campaignOf.get(c.file) || "", c.priority ? "High" : "", c.name, c.company, c.phone, c.city, status, c.interest, c.next, c.value || "", c.followUp, c.attempts, fmtWhen(c.lastCallAt), l ? l.n : "", owner.name].map(cell).join(","));
  }
  const fname = `calldesk-${owner.name.replace(/[^\w]+/g, "-").toLowerCase()}-${new Date().toISOString().slice(0, 10)}.csv`;
  res.set("Content-Type", "text/csv; charset=utf-8");
  res.set("Content-Disposition", `attachment; filename="${fname}"`);
  res.send("﻿" + lines.join("\r\n"));
}));

/* ---------- RingCentral recordings + AI transcripts (optional) ---------- */
rc = require("./src/ringcentral")({ app, db, auth, managerOnly, h, dataDir: db.path ? path.dirname(db.path) : path.join(__dirname, "data") });
app.get("/api/features", auth, (req, res) => res.json({ ringcentral: rc.enabled() }));

/* ---------- health check (Render pings this) ---------- */
app.get("/healthz", async (req, res) => {
  try { await db.get("SELECT 1 AS ok"); res.json({ ok: true, db: db.kind }); }
  catch (e) { res.status(503).json({ ok: false, error: "database unreachable" }); }
});

/* ---------- backup download (admins) ----------
 * One JSON file with every table except sign-in sessions. Works the same on Supabase and on the local file,
 * and scripts/restore.js loads it into an empty database of either kind. */
app.get("/api/backup", auth, managerOnly, h(async (req, res) => {
  const out = { app: "CallDesk", format: 1, exportedAt: now(), from: db.kind, tables: {} };
  for (const t of ["users", "settings", "files", "contacts", "calls", "rc_calls"]) out.tables[t] = await db.all(`SELECT * FROM ${t}`);
  res.set("Content-Type", "application/json");
  res.set("Content-Disposition", `attachment; filename="calldesk-backup-${new Date().toISOString().slice(0, 10)}.json"`);
  res.send(JSON.stringify(out));
}));

/* ---------- static app ---------- */
app.use("/vendor", express.static(path.join(__dirname, "node_modules", "xlsx", "dist"), { maxAge: "30d" }));
app.use(express.static(path.join(__dirname, "public"), { index: "index.html" }));
app.use("/api", (req, res) => res.status(404).json({ error: "Not found." }));
app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));
app.use((err, req, res, next) => {
  if (err.type === "entity.parse.failed") return res.status(400).json({ error: "The request wasn't valid JSON." });
  if (err.type === "entity.too.large") return res.status(413).json({ error: "That file is too large to import in one go. Split it into smaller files." });
  console.error(err);
  if (res.headersSent) return;
  const dbDown = ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "57P01", "57P03", "53300"].includes(err.code) || /timeout|terminat|connection/i.test(err.message || "");
  if (dbDown) return res.status(503).json({ error: "Can't reach the database right now. Please try again in a minute." });
  res.status(500).json({ error: "Something went wrong on the server. Please try again." });
});

/* ---------- first admin from settings ---------- */
async function seedAdmin() {
  const user = cleanLogin(process.env.ADMIN_USERNAME), pw = String(process.env.ADMIN_PASSWORD || "");
  const name = str(process.env.ADMIN_NAME, 80) || "Admin";
  if (!user || !pw) {
    if ((await countUsers()) === 0) console.warn("No users yet. Set ADMIN_USERNAME and ADMIN_PASSWORD and restart to create the first admin.");
    return;
  }
  if (!LOGIN_RE.test(user)) return console.error("ADMIN_USERNAME must be 3+ characters: letters, numbers, . _ - @ only.");
  if (pw.length < 8) return console.error("ADMIN_PASSWORD must be at least 8 characters. Admin not created.");
  if (pw === "change-this-password") console.warn("WARNING: ADMIN_PASSWORD is still the example value from .env.example. Change it before anyone else can reach this server.");
  const existing = await userByEmail(user);
  if (!existing) {
    await db.run("INSERT INTO users (id,name,email,pass_hash,role,created_at) VALUES (?,?,?,?,?,?) ON CONFLICT (email) DO NOTHING", [id(), name, user, await bcrypt.hash(pw, 10), "manager", now()]);
    console.log(`Created admin "${user}" from ADMIN_USERNAME / ADMIN_PASSWORD`);
  } else if (process.env.ADMIN_RESET_PASSWORD === "true") {
    await db.run("UPDATE users SET pass_hash = ?, role = 'manager', active = 1 WHERE id = ?", [await bcrypt.hash(pw, 10), existing.id]);
    await db.run("DELETE FROM sessions WHERE user_id = ?", [existing.id]);
    console.log(`Reset password for admin "${user}" from ADMIN_PASSWORD. Set ADMIN_RESET_PASSWORD back to false.`);
  }
}

/* ---------- start ---------- */
let server;
(async () => {
  try { await db.init(); }
  catch (e) {
    console.error(`Can't open the database (${db.kind} at ${db.where}): ${e.message}`);
    if (db.kind === "postgres") console.error("Check DATABASE_URL: use Supabase's \"Session pooler\" connection string (port 5432) with your database password filled in. See DEPLOY.md.");
    process.exit(1);
  }
  console.log(`Database: ${db.kind === "postgres" ? "PostgreSQL at " + db.where : "local file " + db.where}`);
  if (ON_RENDER && db.kind === "sqlite") console.warn("WARNING: ALLOW_LOCAL_DB=true, so data is in a local file that Render deletes on every deploy or restart.");
  await seedAdmin();
  rc.start();
  // clear expired sessions once an hour
  setInterval(() => db.run("DELETE FROM sessions WHERE expires_at <= ?", [now()]).catch(() => {}), 3600e3).unref();
  server = app.listen(PORT, "0.0.0.0", () => console.log(`CallDesk running on port ${PORT}${ON_RENDER ? " (Render)" : ""}`));
})();

// clean shutdown: Render sends SIGTERM before each deploy/restart
function shutdown(sig) {
  console.log(`${sig} received, shutting down`);
  const done = async () => { try { await db.close(); } catch (e) {} process.exit(0); };
  if (server) server.close(done); else done();
  setTimeout(() => process.exit(0), 8000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

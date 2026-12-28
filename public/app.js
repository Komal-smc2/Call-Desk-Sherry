/* CallDesk front end. Talks to the server's /api routes. */
(() => {
"use strict";
const $ = s => document.querySelector(s);
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const ic = n => `<svg class="i"><use href="#i-${n}"/></svg>`;
const pad = n => String(n).padStart(2, "0");
const ymd = d => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
const today = () => ymd(new Date());
const addDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return ymd(d); };
const fmtDay = s => { if (!s) return ""; const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d).toLocaleDateString("en-IN", {day: "numeric", month: "short"}); };
const fmtTime = iso => { if (!iso) return ""; const d = new Date(iso), noTime = !d.getHours() && !d.getMinutes(), t = noTime ? "" : ", " + d.toLocaleTimeString("en-IN", {hour: "numeric", minute: "2-digit"});
  return (ymd(d) === today() ? "Today" : ymd(d) === addDays(-1) ? "Yesterday" : d.toLocaleDateString("en-IN", {day: "numeric", month: "short", ...(d.getFullYear() !== new Date().getFullYear() ? {year: "numeric"} : {})})) + t; };
const daysAgo = iso => { if (!iso) return ""; const a = new Date(iso); a.setHours(0, 0, 0, 0); const b = new Date(); b.setHours(0, 0, 0, 0); const n = Math.round((b - a) / 864e5); return n <= 0 ? "today" : n === 1 ? "yesterday" : n < 60 ? n + " days ago" : Math.round(n / 30) + " months ago"; };
const lastCallLine = c => c.lastCallAt ? `Last call: <b>${fmtTime(c.lastCallAt)}</b> <span class="mute">(${daysAgo(c.lastCallAt)})</span>` : `<span class="mute">Not called yet</span>`;
// a date-time from an imported file: a real date cell, an Excel serial number, or text (day first, as written in India)
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
function parseWhen(raw, txt) {
  let d = null;
  if (raw instanceof Date && !isNaN(raw)) d = raw;
  else if (typeof raw === "number" && raw > 30000 && raw < 80000) { const u = new Date(Math.round((raw - 25569) * 864e5)); d = new Date(u.getUTCFullYear(), u.getUTCMonth(), u.getUTCDate(), u.getUTCHours(), u.getUTCMinutes()); }
  else {
    const t = String(txt ?? raw ?? "").trim().toLowerCase(); if (!t) return "";
    const tm = (h, mi, ap) => { h = +h || 0; if (ap === "pm" && h < 12) h += 12; if (ap === "am" && h === 12) h = 0; return [h, +mi || 0]; };
    let m = t.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})(?:[ t,]+(\d{1,2})[:.](\d{2})(?::\d{2})?\s*(am|pm)?)?/);
    if (m) { const [h, mi] = tm(m[4], m[5], m[6]); d = new Date(+m[1], +m[2] - 1, +m[3], h, mi); }
    else if ((m = t.match(/^(\d{1,2})[-\/. ]+(\d{1,2}|[a-z]{3,9})[-\/. ,]+(\d{2,4})(?:[ t,]+(\d{1,2})[:.](\d{2})(?::\d{2})?\s*(am|pm)?)?/))) {
      const mo = /^\d/.test(m[2]) ? +m[2] : MONTHS.indexOf(m[2].slice(0, 3)) + 1, y = m[3].length === 2 ? 2000 + +m[3] : +m[3], [h, mi] = tm(m[4], m[5], m[6]);
      if (mo >= 1 && mo <= 12 && +m[1] >= 1 && +m[1] <= 31) d = new Date(y, mo - 1, +m[1], h, mi);
    } else { const p = Date.parse(t); if (Number.isFinite(p)) d = new Date(p); }
  }
  if (!d || isNaN(d) || d > new Date(Date.now() + 5 * 6e4) || d.getFullYear() < 2000) return "";
  return d.toISOString();
}
const ago = iso => { if (!iso) return "never"; const m = (Date.now() - new Date(iso)) / 6e4; return m < 2 ? "just now" : m < 60 ? Math.round(m) + " min ago" : m < 1440 ? Math.round(m / 60) + " h ago" : Math.round(m / 1440) + " d ago"; };
const inr = n => "₹" + Math.round(n || 0).toLocaleString("en-IN");
const pct = (a, b) => b ? Math.round(a / b * 100) + "%" : "–";
const initials = s => (s || "?").trim().split(/\s+/).map(w => w[0]).slice(0, 2).join("").toUpperCase();
const telOf = p => String(p || "").replace(/[^\d+]/g, "");
function toast(t) { const b = $("#toastBox"); b.innerHTML = `<div class="toast" role="status">${esc(t)}</div>`; clearTimeout(toast.h); toast.h = setTimeout(() => b.innerHTML = "", 2600); }

/* ---------- API ---------- */
async function api(path, opts = {}) {
  const r = await fetch("/api" + path, {method: opts.method || "GET", credentials: "same-origin",
    headers: opts.body !== undefined ? {"Content-Type": "application/json"} : {}, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined});
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && !opts.quiet401) { signedOut(); throw new Error(j.error || "Please sign in."); }
  if (!r.ok) throw new Error(j.error || "Something went wrong. Try again.");
  return j;
}

/* ---------- call fields ---------- */
const STATUS = ["Connected", "Not answered", "Busy", "Switched off", "Call back later", "Wrong number"];
const NOCONN = ["Not answered", "Busy", "Switched off"];
const SPOKE = ["Decision maker", "Staff / receptionist", "Wrong person"];
const INTEREST = ["Hot", "Warm", "Cold"];
const NEXT = ["Send quotation", "Meeting booked", "Call back", "Deal closed", "Not interested"];
const OBJ = ["Price too high", "Has a supplier", "No need now", "Needs approval", "Budget later", "Other"];
const cls = s => ({"Connected": "b-b", "Hot": "b-o", "Warm": "b-b", "Deal closed": "b-g", "Meeting booked": "b-g", "Send quotation": "b-b", "Call back": "b-o", "Not interested": "b-r", "Wrong number": "b-r", "Not answered": "b-o", "Busy": "b-o", "Switched off": "b-o", "Call back later": "b-o"}[s] || "");
const CLOSED = c => c.next === "Deal closed" || c.next === "Not interested" || c.last?.s === "Wrong number";
const PRI = c => c.priority ? `<span class="pri-ic" title="High priority" aria-label="High priority">${ic("star")}</span>` : "";
const starBtn = c => `<button type="button" class="star" data-star="${esc(c.id)}" aria-pressed="${!!c.priority}">${ic("star")}${c.priority ? "High priority" : "Mark high priority"}</button>`;
const byPri = (a, b) => (b.priority ? 1 : 0) - (a.priority ? 1 : 0);
const statusOf = c => !c.attempts ? (c.calledBefore ? "Called before" : "New") : c.last.s === "Connected" ? (c.next || "Connected") : c.last.s;

/* ---------- state ---------- */
let me = null, page = "", target = 40, features = {}, unmatched = [], rcExts = null;
let mine = [], myFiles = [], mineLoaded = false;
let team = [], tdata = {}, teamLoaded = false, sel = "", users = [];
let ui = {filter: "all", q: "", fsel: "", shown: 100, period: "week", mfilter: "all", mq: ""};
let drawer = null, cm = null, form = {}, imp = {step: 1}, poll = 0;
const resetForm = () => form = {s: "", w: "", i: "", x: "", req: "", v: "", obj: "", n: "", f: "", when: "now", ad: "", atm: ""};
resetForm();
const isIntern = () => me?.role === "intern";
/* team label, set by the admin in Settings (default Salesperson / Salespeople) */
let LBL = {one: "Salesperson", many: "Salespeople"};
const lc = s => /^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s;
const L1 = () => esc(LBL.one), Lm = () => esc(LBL.many), l1 = () => esc(lc(LBL.one)), lm = () => esc(lc(LBL.many));
const applySettings = s => { target = s.target; LBL = {one: s.roleLabel || "Salesperson", many: s.roleLabelPlural || "Salespeople"}; };
const listOf = uid => uid === me?.id ? mine : (tdata[uid]?.contacts || []);
const nameOf = uid => uid === me?.id ? me.name : (team.find(t => t.id === uid)?.name || LBL.one);

/* ---------- stats ---------- */
function periodStart(p) { const d = new Date(); d.setHours(0, 0, 0, 0); if (p === "week") d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); if (p === "month") d.setDate(1); return p === "all" ? "" : d.toISOString(); }
function stats(list, start) {
  const all = list.flatMap(c => (c.calls || []).map(h => ({...h, c})));
  const calls = all.filter(h => h.at >= start), conn = calls.filter(h => h.s === "Connected");
  const t = today(), open = list.filter(c => !CLOSED(c)), deals = calls.filter(h => h.x === "Deal closed");
  return {all, calls, n: calls.length, nc: conn.length, reached: new Set(conn.map(h => h.c.id)).size,
    dm: conn.filter(h => h.w === "Decision maker").length, meet: calls.filter(h => h.x === "Meeting booked").length,
    deals: deals.length, dealsV: deals.reduce((s, h) => s + (h.v || 0), 0),
    hot: open.filter(c => c.interest === "Hot").length, warm: open.filter(c => c.interest === "Warm").length,
    pipe: open.filter(c => c.interest === "Hot" || c.interest === "Warm").reduce((s, c) => s + (c.value || 0), 0),
    overdue: open.filter(c => c.followUp && c.followUp < t).length, dueToday: open.filter(c => c.followUp && c.followUp <= t).length,
    contacted: list.filter(c => c.attempts).length, total: list.length,
    today: all.filter(h => ymd(new Date(h.at)) === t).length, todayConn: all.filter(h => ymd(new Date(h.at)) === t && h.s === "Connected").length};
}
const kpi = (k, v, s, warn) => `<div class="kpi ${warn ? "warn" : ""}"><div class="k">${k}</div><div class="v">${v}</div>${s ? `<div class="s">${s}</div>` : ""}</div>`;
const kpiBlock = S => `<div class="kpis">${kpi("Calls made", S.n, `${S.nc} connected · ${pct(S.nc, S.n)} pick-up`)}${kpi("People spoken to", S.reached, `${S.dm} with decision makers`)}${kpi("Hot leads now", S.hot, `${S.warm} warm`)}${kpi("Meetings booked", S.meet)}${kpi("Deals closed", S.deals, inr(S.dealsV))}${kpi("Open pipeline", inr(S.pipe), "hot + warm leads")}${kpi("Contacted", `${S.contacted}/${S.total}`, pct(S.contacted, S.total) + " of the sheet")}${kpi("Follow-ups overdue", S.overdue, S.overdue ? "need a call today" : "all on track", S.overdue > 0)}</div>`;
function daysChart(all) {
  const days = []; for (let i = 13; i >= 0; i--) { const d = addDays(-i), dc = all.filter(h => ymd(new Date(h.at)) === d); days.push({d, n: dc.length, c: dc.filter(h => h.s === "Connected").length}); }
  const mx = Math.max(1, ...days.map(x => x.n));
  return `<div class="days">${days.map(x => `<div class="day" title="${fmtDay(x.d)}: ${x.n} calls, ${x.c} connected"><div class="stk"><div class="a" style="height:${(x.n - x.c) / mx * 100}%"></div><div class="c" style="height:${x.c / mx * 100}%;${x.n - x.c ? "" : "border-radius:4px 4px 0 0"}"></div></div><div class="n">${x.n ? `<b style="color:var(--ink)">${x.n}</b>` : "&nbsp;"}</div><div class="n">${fmtDay(x.d).split(" ")[0]}</div></div>`).join("")}</div>
    <div class="legend"><span><i style="background:var(--sky)"></i>Connected</span><span><i style="background:var(--soft)"></i>No answer / busy</span></div>`;
}
const hbar = rows => { const mx = Math.max(1, ...rows.map(r => r[1])); return rows.map(([l, n, c]) => `<div class="hb"><span>${esc(l)}</span><div class="tr"><i style="width:${n / mx * 100}%;background:${c}"></i></div><span class="c">${n}</span></div>`).join(""); };
function quality(list) { const o = list.filter(c => !CLOSED(c)); return hbar([["Hot", o.filter(c => c.interest === "Hot").length, "var(--org)"], ["Warm", o.filter(c => c.interest === "Warm").length, "var(--sky)"], ["Cold", o.filter(c => c.interest === "Cold").length, "var(--soft)"], ["Deal closed", list.filter(c => c.next === "Deal closed").length, "var(--gi)"], ["Not interested", list.filter(c => c.next === "Not interested").length, "var(--ri)"], ["Not called yet", list.filter(c => !c.attempts).length, "var(--ni)"]]); }
function objections(calls) { const oc = {}; for (const h of calls) if (h.obj) oc[h.obj] = (oc[h.obj] || 0) + 1; const r = Object.entries(oc).sort((a, b) => b[1] - a[1]).map(([k, n]) => [k, n, "var(--oi)"]); return r.length ? hbar(r) : `<p class="mute" style="margin:0">No objections logged in this period.</p>`; }
function feed(all, n) {
  const f = all.slice().sort((a, b) => b.at.localeCompare(a.at)).slice(0, n);
  return f.length ? `<ul class="feed">${f.map(h => `<li><div><b>${esc(h.c.name || "No name")}</b>${h.c.company ? `<span class="mute"> · ${esc(h.c.company)}</span>` : ""} <span class="badge ${cls(h.x || h.s)}">${esc(h.x || h.s)}</span> ${h.i ? `<span class="badge ${cls(h.i)}">${esc(h.i)}</span>` : ""}</div>${h.req ? `<div>Needs ${esc(h.req)}${h.v ? " · " + inr(h.v) : ""}</div>` : ""}${h.n ? `<div>${esc(h.n)}</div>` : ""}<div class="t">${fmtTime(h.at)}${h.f ? " · follow up " + fmtDay(h.f) : ""}</div></li>`).join("")}</ul>` : `<p class="mute" style="margin:0">Updates appear here as calls are logged.</p>`;
}

/* ---------- contacts table ---------- */
const FILTERS = [
  ["all", "All", () => true],
  ["pri", "High priority", c => c.priority && !CLOSED(c)],
  ["todo", "Not called", c => !c.attempts && !c.calledBefore],
  ["due", "Follow-up due", c => c.followUp && c.followUp <= today() && !CLOSED(c)],
  ["noans", "No answer", c => c.last && NOCONN.includes(c.last.s) && !CLOSED(c)],
  ["hot", "Hot & warm", c => (c.interest === "Hot" || c.interest === "Warm") && !CLOSED(c)],
  ["won", "Won", c => c.next === "Deal closed"],
  ["lost", "Lost", c => c.next === "Not interested" || c.last?.s === "Wrong number"],
];
function filtered(list, f, q, file) {
  const fn = FILTERS.find(x => x[0] === f)[2], qq = q.trim().toLowerCase();
  let r = (file ? list.filter(c => c.file === file) : list).filter(fn);
  if (qq) r = r.filter(c => [c.name, c.company, c.phone, c.city, c.last?.n, c.last?.req].join(" ").toLowerCase().includes(qq));
  return r.sort((a, b) => byPri(a, b) || (f === "due" ? (a.followUp || "").localeCompare(b.followUp || "") : (f === "todo" || f === "all") ? ((a.file || "").localeCompare(b.file || "") || (a.row || 0) - (b.row || 0)) : ((b.lastCallAt || "").localeCompare(a.lastCallAt || ""))));
}
function table(rows, uid) {
  if (!rows.length) return `<div class="empty">No contacts match.</div>`;
  const t = today();
  return `<table><thead><tr><th>Person</th><th class="hide-m">Phone</th><th>Status</th><th class="hide-m">Interest</th><th class="hide-m">Last call</th><th>Follow-up</th></tr></thead><tbody>${rows.slice(0, ui.shown).map(c => {
    const s = statusOf(c), fu = c.followUp && !CLOSED(c) ? c.followUp : "";
    return `<tr data-id="${esc(c.id)}" data-uid="${esc(uid)}"><td><div class="pn"><div class="av">${esc(initials(c.name))}</div><div><b>${esc(c.name || "No name")}${PRI(c)}</b><small>${esc(c.company || c.city || "")}</small></div></div></td>
    <td class="hide-m nowrap">${esc(c.phone || "")}</td><td><span class="badge ${cls(s)}">${esc(s)}</span></td>
    <td class="hide-m">${c.interest && !CLOSED(c) ? `<span class="badge ${cls(c.interest)}">${esc(c.interest)}</span>` : ""}</td>
    <td class="hide-m"><div class="clip">${c.lastCallAt ? `<span class="nowrap">${fmtTime(c.lastCallAt)}</span>${c.last && (c.last.n || c.last.req) && c.last.at === c.lastCallAt ? `<small class="mute" style="display:block">${esc(c.last.n || c.last.req)}</small>` : ""}` : `<span class="mute">Not called</span>`}</div></td>
    <td class="nowrap">${fu ? `<span class="${fu <= t ? "due" : "mute"}">${fu < t ? "Overdue · " : ""}${fu === t ? "Today" : fmtDay(fu)}</span>` : ""}</td></tr>`; }).join("")}</tbody></table>${rows.length > ui.shown ? `<button class="more" data-more>Show ${Math.min(100, rows.length - ui.shown)} more of ${rows.length - ui.shown}</button>` : ""}`;
}

/* ---------- sign in ---------- */
function showGate(which) {
  $("#s-app").hidden = true; $("#s-login").hidden = false; $("#gLoading").hidden = true;
  $("#loginForm").hidden = false;
  setTimeout(() => $("#lEmail").focus(), 30);
}
function signedOut() { clearInterval(poll); me = null; $("#lEmail").value = ""; $("#lPass").value = ""; $("#lMsg").textContent = ""; closeLayer(); closeModal(); mine = []; myFiles = []; team = []; tdata = {}; mineLoaded = teamLoaded = false; showGate("login"); }
$("#loginForm").addEventListener("submit", async e => {
  e.preventDefault(); $("#lMsg").textContent = "";
  const b = e.submitter || $("#loginForm button"); b.disabled = true;
  try { const r = await api("/auth/login", {method: "POST", body: {username: $("#lEmail").value.trim(), password: $("#lPass").value}, quiet401: true}); $("#lPass").value = ""; enter(r.user); }
  catch (err) { $("#lMsg").textContent = err.message; }
  b.disabled = false;
});
document.addEventListener("click", async e => {
  if (e.target.closest("[data-out]")) { try { await api("/auth/logout", {method: "POST", body: {}}); } catch (err) {} signedOut(); }
  if (e.target.closest("[data-account]")) accountDialog();
});

/* ---------- shell ---------- */
const NAVS = {intern: [["home", "Today", "home"], ["contacts", "Contacts", "list"], ["import", "Import", "up"], ["perf", "My results", "chart"]],
  manager: [["team", "Overview", "chart"], ["interns", "__LM__", "list"], ["users", "Users", "team"], ["settings", "Settings", "gear"]]};
async function enter(user) {
  me = user;
  $("#s-login").hidden = true; $("#s-app").hidden = false;
  $("#meName").textContent = me.name; $("#meAv").textContent = initials(me.name); const roleTxt = () => $("#meRole").textContent = me.role === "manager" ? "Admin" : LBL.one; roleTxt();
  api("/settings").then(s => { applySettings(s); roleTxt(); renderNav(); if (page) PAGES[page].mount(); }).catch(() => {});
  api("/features").then(f => { features = f; if (page) PAGES[page].mount(); }).catch(() => {});
  go(me.role === "manager" ? "team" : "home");
  await refresh();
  clearInterval(poll);
  poll = setInterval(() => { if (document.visibilityState === "visible") refresh(); }, 20000);
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && me) refresh(); });
async function refresh() {
  try {
    if (isIntern()) { const [c, f, u] = await Promise.all([api("/contacts"), api("/files"), api("/rc/unmatched").catch(() => ({calls: []}))]); mine = c.contacts; myFiles = f.files; unmatched = u.calls; mineLoaded = true; }
    else {
      const d = await api("/team"); team = d.interns; tdata = {};
      for (const t of team) tdata[t.id] = {contacts: [], files: []};
      for (const c of d.contacts) tdata[c.owner]?.contacts.push(c);
      for (const f of d.files) tdata[f.owner]?.files.push(f);
      teamLoaded = true;
    }
    update();
  } catch (e) { if (me) { mineLoaded = teamLoaded = true; update(); } }
}
function renderNav() {
  const due = isIntern() ? mine.filter(c => c.followUp && c.followUp <= today() && !CLOSED(c)).length : 0;
  $("#nav").innerHTML = NAVS[me.role].map(([k, l, i]) => [k, l === "__LM__" ? Lm() : l, i]).map(([k, l, i]) => `<button data-go="${k}" aria-current="${page === k ? "page" : "false"}">${ic(i)}<span>${l}</span>${k === "home" && due ? `<span class="ct">${due}</span>` : ""}</button>`).join("");
}
$("#nav").onclick = e => { const b = e.target.closest("[data-go]"); if (b) { if (b.dataset.go === "interns") sel = ""; go(b.dataset.go); } };
function go(p) { page = p; ui.shown = 100; renderNav(); PAGES[p].mount(); window.scrollTo(0, 0); }
let raf = 0;
function update() { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { if (!me || !page) return; renderNav(); PAGES[page].update?.(); refreshLayer(); }); }
document.addEventListener("click", e => {
  if (e.target.closest("[data-more]")) { ui.shown += 100; update(); return; }
  const tr = e.target.closest("tr[data-id]"); if (tr) openDrawer(tr.dataset.uid, tr.dataset.id);
  const r = e.target.closest(".r[data-id]"); if (r) openDrawer(r.dataset.uid, r.dataset.id);
  const g = e.target.closest("[data-go2]"); if (g) { if (g.dataset.f) ui.filter = g.dataset.f; go(g.dataset.go2); }
  if (e.target.closest("[data-start]")) startCalling();
});

const PAGES = {};

/* =============== INTERN =============== */
function queue() {
  const t = today();
  const due = mine.filter(c => !CLOSED(c) && c.followUp && c.followUp <= t).sort((a, b) => byPri(a, b) || a.followUp.localeCompare(b.followUp));
  const fresh = mine.filter(c => !c.attempts).sort((a, b) => byPri(a, b) || (a.file || "").localeCompare(b.file || "") || (a.row || 0) - (b.row || 0));
  const ids = [...due, ...fresh];
  return {due, fresh, pri: ids.filter(c => c.priority).length, ids: [...ids.filter(c => c.priority), ...ids.filter(c => !c.priority)].map(c => c.id)};
}
const greet = () => { const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening"; };
PAGES.home = {
  mount() { $("#view").innerHTML = `<div class="ph"><div><h1>${greet()}, ${esc(me.name.split(" ")[0])}</h1><p>${new Date().toLocaleDateString("en-IN", {weekday: "long", day: "numeric", month: "long"})}</p></div></div><div id="hb"></div>`; this.update(); },
  update() {
    if (!mineLoaded) { $("#hb").innerHTML = `<div class="card empty">Loading your desk…</div>`; return; }
    if (!mine.length) { $("#hb").innerHTML = `<div class="card" style="text-align:center;padding:48px 24px"><div class="drop" style="border:0;background:none;padding:0"><div class="ico">${ic("up")}</div></div><h2 style="font-size:24px">Import your first contact list</h2><p class="mute" style="max-width:440px;margin:8px auto 22px">Upload the Excel or CSV file you got. Every person in it becomes a row you can call and update.</p><button class="btn pri lg" data-go2="import">${ic("up")} Import contacts</button></div>`; return; }
    const S = stats(mine, periodStart("today")), Q = queue(), done = Math.min(1, S.today / Math.max(1, target)), C = 2 * Math.PI * 62, dueList = Q.due.slice(0, 6);
    $("#hb").innerHTML = `<div class="grid g2" style="margin-bottom:16px">
      <div class="card"><div class="hero"><div class="ring"><svg viewBox="0 0 150 150"><circle cx="75" cy="75" r="62" stroke="var(--n)" stroke-width="12" fill="none"/><circle cx="75" cy="75" r="62" stroke="var(--sky)" stroke-width="12" fill="none" stroke-linecap="round" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - done)}"/></svg><div class="c"><b>${S.today}</b><span>of ${target} calls</span></div></div>
        <div><h3 style="font-size:20px;margin:0">${S.today >= target ? "Target reached. Great work today." : S.today ? `${target - S.today} more calls to hit today's target` : "Let's make the first call"}</h3>
        <div class="stats3"><div><b>${S.todayConn}</b><span>connected today</span></div><div><b>${S.hot}</b><span>hot leads</span></div><div><b style="${S.overdue ? "color:var(--oi)" : ""}">${S.dueToday}</b><span>follow-ups due</span></div></div></div></div></div>
      <div class="card queue"><h3>Your call queue</h3><div class="big">${Q.ids.length}</div><div class="qs">${Q.pri ? `<span><i style="background:var(--oi)"></i>${Q.pri} high priority first</span>` : ""}<span><i style="background:var(--org)"></i>${Q.due.length} follow-ups due</span><span><i style="background:var(--sky)"></i>${Q.fresh.length} not called yet</span></div>
        <button class="btn pri lg" style="width:100%" data-start ${Q.ids.length ? "" : "disabled"}>${ic("phone")} ${Q.ids.length ? "Start calling" : "Queue is clear"}</button></div></div>
      <div class="grid g2"><div class="card"><h3>Follow-ups due</h3>${dueList.length ? `<div class="rowlist">${dueList.map(c => `<div class="r" data-id="${esc(c.id)}" data-uid="${esc(me.id)}"><div class="av" style="width:34px;height:34px;font-size:12px;background:var(--o);color:var(--oi)">${esc(initials(c.name))}</div><div class="t"><b>${esc(c.name)}${PRI(c)}</b><small>${esc(c.company || "")}${c.lastCallAt ? " · last call " + fmtTime(c.lastCallAt) : ""}${c.last?.n ? " · " + esc(c.last.n.slice(0, 60)) : ""}</small></div><span class="due">${c.followUp < today() ? "Overdue" : "Today"}</span></div>`).join("")}</div>${Q.due.length > 6 ? `<button class="link" data-go2="contacts" data-f="due">See all ${Q.due.length}</button>` : ""}` : `<p class="mute" style="margin:0">Nothing due. You're on top of it.</p>`}</div>
      <div class="card"><h3>Today's calls</h3>${feed(S.all.filter(h => ymd(new Date(h.at)) === today()), 6)}</div></div>
      ${unmatched.length ? `<div class="card" style="margin-top:16px"><h3>${ic("mic")} Recorded calls not matched to a contact</h3><p class="mute" style="margin:-6px 0 10px;font-size:14px">The number didn't match anyone in your contacts. Attach each one to the right person.</p><div class="rowlist">${unmatched.slice(0, 8).map(u => `<div class="r" style="cursor:default"><div class="t"><b>${esc(u.name || u.number || "Unknown number")}</b><small>${esc(u.number || "")} · ${mmss(u.dur)} · ${fmtTime(u.at)}${u.summary ? " · " + esc(u.summary.slice(0, 90)) : ""}</small></div><button class="btn alt sm" data-assign="${esc(u.id)}">Attach</button></div>`).join("")}</div></div>` : ""}`;
  }
};
PAGES.contacts = {
  mount() {
    $("#view").innerHTML = `<div class="ph"><div><h1>Contacts</h1><p id="csub"></p></div><div style="display:flex;gap:8px;flex-wrap:wrap"><a class="btn alt" href="/api/export" download>${ic("down")} Export</a><button class="btn alt" data-go2="import">${ic("up")} Import</button></div></div>
      <div class="chips" id="cf" style="margin-bottom:12px"></div>
      <div class="tools"><input class="in" id="cq" type="search" placeholder="Search name, company, phone or notes" value="${esc(ui.q)}" aria-label="Search"><select class="in" id="cfile" style="flex:0 1 220px" aria-label="Campaign"></select></div>
      <div class="tbl" id="ct"></div>`;
    $("#cq").oninput = e => { ui.q = e.target.value; ui.shown = 100; this.update(); };
    $("#cfile").onchange = e => { ui.fsel = e.target.value; this.update(); };
    $("#cf").onclick = e => { const b = e.target.closest("[data-f]"); if (b) { ui.filter = b.dataset.f; ui.shown = 100; this.update(); } };
    this.update();
  },
  update() {
    const scope = ui.fsel ? mine.filter(c => c.file === ui.fsel) : mine;
    $("#csub").textContent = mine.length ? `${mine.length} people · ${mine.filter(c => c.lastCallAt).length} contacted` : "No contacts yet";
    $("#cf").innerHTML = FILTERS.map(([k, l, fn]) => `<button class="chip" data-f="${k}" aria-pressed="${ui.filter === k}">${l}<b>${scope.filter(fn).length}</b></button>`).join("");
    $("#cfile").innerHTML = `<option value="">All campaigns</option>` + myFiles.map(f => `<option value="${esc(f.id)}" ${f.id === ui.fsel ? "selected" : ""}>${esc(f.campaign || f.name)}</option>`).join("");
    $("#ct").innerHTML = !mineLoaded ? `<div class="empty">Loading…</div>` : !mine.length ? `<div class="empty">No contacts yet. <button class="link" data-go2="import">Import a file</button></div>` : table(filtered(mine, ui.filter, ui.q, ui.fsel), me.id);
  }
};
const periodSeg = id => `<div class="seg" id="${id}">${["today", "week", "month", "all"].map(p => `<button data-p="${p}" aria-pressed="${ui.period === p}">${{today: "Today", week: "This week", month: "This month", all: "All time"}[p]}</button>`).join("")}</div>`;
document.addEventListener("click", e => { const b = e.target.closest("#mp [data-p]"); if (b) { ui.period = b.dataset.p; update(); } });
PAGES.perf = {
  mount() { $("#view").innerHTML = `<div class="ph"><div><h1>My results</h1><p>The same numbers your admin sees.</p></div>${periodSeg("mp")}</div><div id="pb"></div>`; this.update(); },
  update() {
    document.querySelectorAll("#mp button").forEach(b => b.setAttribute("aria-pressed", b.dataset.p === ui.period));
    const S = stats(mine, periodStart(ui.period));
    $("#pb").innerHTML = kpiBlock(S) + `<div class="grid g2"><div class="card"><h3>Calls per day</h3>${daysChart(S.all)}</div><div class="card"><h3>Lead quality</h3>${quality(mine)}</div></div>`;
  }
};

/* ---- import ---- */
let xlsxP = null;
const loadXLSX = () => xlsxP ||= new Promise((res, rej) => { const s = document.createElement("script"); s.src = "/vendor/xlsx.full.min.js"; s.onload = () => res(window.XLSX); s.onerror = () => { xlsxP = null; rej(); }; document.head.appendChild(s); });
const guess = (hs, re, not) => hs.find(h => re.test(h.toLowerCase()) && !(not && not.test(h.toLowerCase()))) || "";
PAGES.import = {
  mount() { $("#view").innerHTML = `<div class="ph"><div><h1>Import contacts</h1><p>Add people from an Excel or CSV file. Your existing contacts stay as they are.</p></div></div><div id="ib"></div>`; this.render(); },
  update() { if (imp.step === 1) this.files(); },
  steps() { const s = imp.step; return `<div class="steps">${["Upload file", "Match columns", "Done"].map((l, i) => `<div class="step ${s === i + 1 ? "on" : s > i + 1 ? "ok" : ""}"><i>${s > i + 1 ? "✓" : i + 1}</i>${l}</div>`).join("")}</div>`; },
  files() { const el = $("#flist"); if (!el) return; el.innerHTML = myFiles.length ? `<div class="card" style="margin-top:16px"><h3>Imported files</h3><div class="flist">${myFiles.map(f => { const cs = mine.filter(c => c.file === f.id), d = cs.filter(c => c.attempts).length; return `<div class="f"><span class="mute">${ic("file")}</span><div class="t"><b>${esc(f.campaign || f.name)}</b><div class="mute" style="font-size:13px">${f.campaign && f.campaign !== f.name ? esc(f.name) + " · " : ""}${cs.length} people · ${d} contacted · added ${fmtTime(f.at)}</div><div class="prog" style="margin-top:6px;max-width:320px"><i style="width:${cs.length ? d / cs.length * 100 : 0}%"></i></div></div><button class="link" data-camp="${esc(f.id)}">Rename</button><button class="link danger" data-del="${esc(f.id)}">Remove</button></div>`; }).join("")}</div></div>` : ""; },
  render() {
    const b = $("#ib"); if (!b) return;
    if (imp.step === 1) {
      b.innerHTML = this.steps() + `<div class="card"><div class="drop" id="drop"><div class="ico">${ic("up")}</div><h3>Drop your file here</h3><p class="mute" style="margin:0 0 18px">Excel (.xlsx, .xls) or CSV. The first row should be the column headings.</p><label class="btn pri">${ic("file")} Choose file<input type="file" id="file" accept=".xlsx,.xls,.csv" hidden></label><p class="msg" id="rmsg"></p></div></div><div id="flist"></div>`;
      const d = $("#drop");
      d.addEventListener("dragover", e => { e.preventDefault(); d.classList.add("over"); });
      d.addEventListener("dragleave", () => d.classList.remove("over"));
      d.addEventListener("drop", e => { e.preventDefault(); d.classList.remove("over"); this.read(e.dataTransfer.files[0]); });
      $("#file").onchange = e => { this.read(e.target.files[0]); e.target.value = ""; };
      this.files();
    } else if (imp.step === 2) {
      const p = imp.p, sel = (k, req) => `<select class="in" data-m="${k}"><option value="">${req ? "Choose a column" : "Not in this file"}</option>${p.hs.map(h => `<option ${p.map[k] === h ? "selected" : ""}>${esc(h)}</option>`).join("")}</select>`;
      b.innerHTML = this.steps() + `<div class="card"><div style="display:flex;gap:12px;align-items:center;margin-bottom:18px"><span class="mute">${ic("file")}</span><div><b>${esc(p.file)}</b><div class="mute" style="font-size:13px">${p.rows.length} people found</div></div><button class="link" style="margin-left:auto" data-restart>Use a different file</button></div>
        <h3 style="margin-bottom:4px">Which column is which?</h3><p class="mute" style="margin:0 0 14px">We've guessed from your column headings. Change any that are wrong.</p>
        <label class="fl" style="max-width:460px">Campaign name <small>shown on every contact from this file and in the exported list</small><input class="in" id="campIn" maxlength="120" value="${esc(p.campaign)}" placeholder="e.g. Diwali offer · Pune retailers"></label>
        <div class="fields"><label>Person's name <small>required</small>${sel("name", 1)}</label><label>Phone number <small>to call from</small>${sel("phone")}</label><label>Company${sel("company")}</label><label>City / area${sel("city")}</label><label>High priority <small>rows that say high, yes or 1</small>${sel("priority")}</label><label>Last called on <small>${p.map.last ? lastHint(p) : "date (and time) of a call made before"}</small>${sel("last")}</label></div>
        <p class="mute" style="font-size:13.5px;margin:0 0 18px">Every other column (${p.hs.length - Object.values(p.map).filter(Boolean).length}) is kept and shown on each person's page.</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap"><button class="btn pri lg" data-imp ${p.map.name ? "" : "disabled"}>Import ${p.rows.length} people</button><button class="btn alt lg" data-restart>Cancel</button></div>
        <p class="msg" id="imsg" role="status"></p></div>`;
      b.querySelectorAll("[data-m]").forEach(s => s.onchange = () => { p.campaign = $("#campIn").value; p.map[s.dataset.m] = s.value; this.render(); });
      $("#campIn").oninput = e => p.campaign = e.target.value;
    } else {
      b.innerHTML = this.steps() + `<div class="card" style="text-align:center;padding:44px 24px"><div class="ok-ic">${ic("check")}</div><h2 style="font-size:24px">${imp.done} people added</h2><p class="mute">They're in your contacts and in today's call queue.</p>
        <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-top:18px"><button class="btn pri lg" data-start>${ic("phone")} Start calling</button><button class="btn alt lg" data-go2="contacts" data-f="todo">View contacts</button><button class="btn alt lg" data-restart>Import another</button></div></div>`;
    }
  },
  async read(f) {
    if (!f) return; $("#rmsg").textContent = "Reading " + f.name + "…";
    try {
      const X = await loadXLSX(), wb = X.read(await f.arrayBuffer(), {type: "array", cellDates: true}), ws = wb.Sheets[wb.SheetNames[0]];
      const txt = X.utils.sheet_to_json(ws, {defval: "", raw: false}), raw = X.utils.sheet_to_json(ws, {defval: "", raw: true});
      const rows = txt.map((r, i) => { Object.defineProperty(r, "__raw", {value: raw[i] || {}, enumerable: false}); return r; }).filter(r => Object.values(r).some(v => String(v).trim()));
      if (!rows.length) { $("#rmsg").innerHTML = `<span class="danger">That file's first sheet is empty.</span>`; return; }
      const hs = Object.keys(rows[0]).filter(h => !/^__EMPTY/.test(h));
      const base = f.name.replace(/\.[^.]+$/, "");
      imp = {step: 2, p: {file: base, campaign: base, rows, hs, map: {last: guess(hs, /last.?call|called on|call date|last contact|contacted on|last spoke|date of call/), priority: guess(hs, /priority|important|vip|urgent/), name: guess(hs, /name|customer|client|person|lead|contact/, /company|business|firm|shop|file|no\.?|number|phone/) || "", phone: guess(hs, /phone|mobile|mob|contact no|number|whatsapp|cell|tel/), company: guess(hs, /company|business|firm|organi|shop|store|brand/), city: guess(hs, /city|location|area|town|place|district|state/)}}};
      this.render();
    } catch (e) { $("#rmsg").innerHTML = `<span class="danger">Couldn't read that file. Save it as .xlsx or .csv and try again.</span>`; }
  },
  async run() {
    const p = imp.p, m = p.map, used = Object.values(m).filter(Boolean);
    document.querySelectorAll("#ib button").forEach(b => b.disabled = true); $("#imsg").textContent = `Importing ${p.rows.length} people…`;
    const rows = p.rows.map(r => { const extra = {}; for (const h of p.hs) { if (used.includes(h)) continue; const v = String(r[h] ?? "").trim(); if (v) extra[h] = v; }
      const g = k => m[k] ? String(r[m[k]] ?? "").trim() : ""; return {name: g("name"), company: g("company"), phone: g("phone"), city: g("city"), priority: /^(high|yes|y|1|true|urgent|important|vip|p1|top|★)\b/i.test(g("priority")), lastCalled: m.last ? parseWhen(r.__raw?.[m.last], r[m.last]) : "", extra}; });
    try { const r = await api("/files", {method: "POST", body: {name: p.file, campaign: ($("#campIn")?.value ?? p.campaign).trim() || p.file, rows}}); imp = {step: 3, done: r.added}; await refresh(); if (page === "import") this.render(); }
    catch (e) { $("#imsg").innerHTML = `<span class="danger">${esc(e.message)}</span>`; document.querySelectorAll("#ib button").forEach(b => b.disabled = false); }
  }
};
document.addEventListener("click", async e => {
  if (e.target.closest("[data-restart]")) { imp = {step: 1}; PAGES.import.render(); }
  if (e.target.closest("[data-imp]")) PAGES.import.run();
  const d = e.target.closest("[data-del]");
  if (d) {
    if (d.dataset.sure !== "1") { d.dataset.sure = "1"; d.textContent = "Click again to delete it and its calls"; setTimeout(() => { if (d.isConnected) { d.dataset.sure = ""; d.textContent = "Remove"; } }, 4000); return; }
    d.disabled = true; d.textContent = "Removing…";
    try { await api("/files/" + encodeURIComponent(d.dataset.del), {method: "DELETE"}); toast("File removed"); await refresh(); } catch (err) { toast(err.message); }
  }
});

/* ---- log form ---- */
const pick = (k, opts) => `<div class="pick" data-k="${k}">${opts.map(o => `<button type="button" data-v="${esc(o)}" aria-pressed="${form[k] === o}">${esc(o)}</button>`).join("")}</div>`;
function formHTML(saveLabel) {
  const conn = form.s === "Connected", final = form.x === "Deal closed" || form.x === "Not interested" || form.s === "Wrong number";
  const showObj = ["Not interested", "Send quotation", "Call back"].includes(form.x) || form.i === "Cold";
  const nowT = new Date().toTimeString().slice(0, 5);
  return `<div class="q"><div class="lb">When was this call?</div><div class="fu"><button type="button" class="chip" data-when="now" aria-pressed="${form.when !== "earlier"}">Just now</button><button type="button" class="chip" data-when="earlier" aria-pressed="${form.when === "earlier"}">Earlier</button>${form.when === "earlier" ? `<input class="in" type="date" id="f-ad" max="${today()}" value="${esc(form.ad || today())}" aria-label="Call date"><input class="in" type="time" id="f-at" value="${esc(form.atm || nowT)}" aria-label="Call time" style="max-width:130px">` : ""}</div>${form.when === "earlier" ? `<p class="mute" style="font-size:13px;margin:6px 0 0">For a call you made before, e.g. before the list was uploaded.</p>` : ""}</div>
    <div class="q"><div class="lb">How did the call go?</div>${pick("s", STATUS)}</div>
    ${conn ? `<div class="q"><div class="lb">Who did you speak to?</div>${pick("w", SPOKE)}</div>
    <div class="q"><div class="lb">How interested are they?</div>${pick("i", INTEREST)}</div>
    <div class="q"><div class="lb">Next step</div>${pick("x", NEXT)}</div>
    <div class="two q"><label class="lb" style="display:grid;gap:6px">What do they need? <input class="in" id="f-req" value="${esc(form.req)}" placeholder="Product, quantity…"></label><label class="lb" style="display:grid;gap:6px">Expected value (₹) <input class="in" id="f-v" inputmode="numeric" value="${esc(form.v)}" placeholder="25000"></label></div>
    ${showObj ? `<div class="q"><div class="lb">What's holding them back? <em>optional</em></div>${pick("obj", OBJ)}</div>` : ""}` : ""}
    ${form.s ? `<div class="q"><label class="lb" for="f-n">${conn ? "Notes for your admin" : "Note"} <em>optional</em></label><textarea class="in" id="f-n" placeholder="${conn ? "What they said, budget, timeline, current supplier, best time to call…" : "e.g. Try after 5 pm"}">${esc(form.n)}</textarea></div>
    ${final ? "" : `<div class="q"><div class="lb">Follow up on</div><div class="fu"><button type="button" class="chip" data-d="1">Tomorrow</button><button type="button" class="chip" data-d="3">In 3 days</button><button type="button" class="chip" data-d="7">Next week</button><input class="in" type="date" id="f-f" value="${esc(form.f)}" aria-label="Follow-up date"></div></div>`}` : ""}
    <button class="btn pri lg" data-save style="width:100%" ${form.s ? "" : "disabled"}>${saveLabel}</button><div class="msg" id="smsg" role="status"></div>`;
}
function grab() { const g = id => document.getElementById(id)?.value; if (g("f-ad") != null) form.ad = g("f-ad"); if (g("f-at") != null) form.atm = g("f-at"); if (g("f-n") != null) form.n = g("f-n"); if (g("f-req") != null) form.req = g("f-req"); if (g("f-v") != null) form.v = g("f-v"); if (g("f-f") != null) form.f = g("f-f"); }
document.addEventListener("click", e => {
  const p = e.target.closest(".pick[data-k] [data-v]"), d = e.target.closest("[data-d]"), w = e.target.closest("[data-when]");
  if (!p && !d && !w) return;
  grab();
  if (w) form.when = w.dataset.when;
  if (p) { const k = p.closest(".pick").dataset.k, v = p.dataset.v; form[k] = form[k] === v && k !== "s" ? "" : v;
    if (k === "s") { if (v !== "Connected") form.w = form.i = form.x = form.obj = ""; if ((NOCONN.includes(v) || v === "Call back later") && !form.f) form.f = addDays(1); }
    if (k === "x") { if (v === "Call back" && !form.f) form.f = addDays(2); if (v === "Send quotation" && !form.f) form.f = addDays(3); if (v === "Meeting booked" && !form.f) form.f = addDays(1); } }
  if (d) form.f = addDays(+d.dataset.d);
  const h = $("#formHost"); if (h) h.innerHTML = formHTML(cm ? "Save & next" : "Save call");
});
async function saveCall(c) {
  grab();
  const v = parseFloat(String(form.v).replace(/[^\d.]/g, "")) || 0;
  let at = "";
  if (form.when === "earlier") {
    const d = new Date(`${form.ad || today()}T${form.atm || "00:00"}`);
    if (isNaN(d)) throw new Error("Pick the date and time of the call.");
    if (d > new Date()) throw new Error("That time is in the future. Pick when the call happened.");
    at = d.toISOString();
  }
  const {when, ad, atm, ...rest} = form;
  const r = await api("/contacts/" + encodeURIComponent(c.id) + "/calls", {method: "POST", body: {...rest, v, at}});
  const i = mine.findIndex(x => x.id === c.id); if (i >= 0) mine[i] = r.contact;
  update();
}

/* ---- contact panel ---- */
const contactHead = c => `${esc([c.company, c.city].filter(Boolean).join(" · ")) || "&nbsp;"}${c.phone ? `<br><a class="callbtn" href="tel:${esc(telOf(c.phone))}">${ic("phone")} ${esc(c.phone)}</a>` : ""}`;
const mmss = n => `${Math.floor((n || 0) / 60)}:${String(Math.round(n || 0) % 60).padStart(2, "0")}`;
function recBlock(r) {
  const head = `<div class="rech">${ic("mic")}<b>Call recording</b><span class="mute">${mmss(r.dur)} · ${r.dir === "Inbound" ? "incoming" : "outgoing"} · ${fmtTime(r.at)}</span></div>`;
  let body = "";
  if (r.status === "pending") body = `<p class="mute">Transcribing… the transcript and AI summary appear a few minutes after the call.</p>`;
  else if (r.status === "error") body = `<p class="danger">Couldn't transcribe this call${r.error ? ": " + esc(r.error) : ""}.</p>`;
  else if (r.status === "skipped") body = `<p class="mute">Not transcribed${r.error ? ": " + esc(r.error.toLowerCase()) : ""}.</p>`;
  else if (r.summary) {
    const a = r.ai || {};
    body = `<div class="aisum"><div class="ait">AI summary${a.interest && a.interest !== "Unclear" ? ` <span class="badge ${cls(a.interest)}">${esc(a.interest)}</span>` : ""}</div><p>${esc(r.summary)}</p>${a.next_step ? `<p><b>Next step:</b> ${esc(a.next_step)}</p>` : ""}${(a.key_points || []).length ? `<ul>${a.key_points.map(k => `<li>${esc(k)}</li>`).join("")}</ul>` : ""}</div>`;
  }
  return `<div class="rec" data-rec="${esc(r.id)}">${head}${body}<div class="recb"><button class="btn alt sm" data-play="${esc(r.id)}">${ic("play")} Play recording</button>${r.status === "done" && r.summary ? `<button class="btn alt sm" data-tx="${esc(r.id)}">Show transcript</button>` : ""}</div><div class="recx" id="recx-${esc(r.id)}"></div></div>`;
}
function history(c) {
  const recs = c.recs || [];
  const byCall = new Map(recs.filter(r => r.callId).map(r => [r.callId, r]));
  const items = (c.calls || []).map(x => ({at: x.at, call: x, rec: byCall.get(x.id)}))
    .concat(recs.filter(r => !r.callId || !(c.calls || []).some(x => x.id === r.callId)).map(r => ({at: r.at, rec: r})))
    .sort((a, b) => b.at.localeCompare(a.at));
  if (c.calledBefore) items.push({at: c.calledBefore, before: true});
  items.sort((a, b) => b.at.localeCompare(a.at));
  if (!items.length) return `<p class="mute" style="margin:0">No calls yet.</p>`;
  return `<ul class="hist">${items.map(it => it.before ? `<li><div><span class="badge">Called before</span></div><div class="t">${fmtTime(it.at)} · from the imported file</div></li>` : histItem(it)).join("")}</ul>`;
}
function histItem(it) {
  return [it].map(({call: x, rec}) => x ? `<li><div><span class="badge ${cls(x.s)}">${esc(x.s)}</span> ${x.i ? `<span class="badge ${cls(x.i)}">${esc(x.i)}</span>` : ""} ${x.x ? `<span class="badge ${cls(x.x)}">${esc(x.x)}</span>` : ""}</div><div class="t">${fmtTime(x.at)}${x.w ? " · spoke to " + esc(x.w.toLowerCase()) : ""}${x.f ? " · follow up " + fmtDay(x.f) : ""}</div>${x.req || x.v ? `<p>Needs ${esc(x.req || "–")}${x.v ? " · " + inr(x.v) : ""}</p>` : ""}${x.obj ? `<p>Holding back: ${esc(x.obj)}</p>` : ""}${x.n ? `<p><span class="mute">Notes:</span> ${esc(x.n)}</p>` : ""}${rec ? recBlock(rec) : ""}</li>`
    : `<li class="li-rec">${recBlock(rec)}${isIntern() && drawer && !drawer.ro ? `<p class="mute" style="font-size:13px;margin:6px 0 0">Not logged yet. Log the call above and this recording attaches to it.</p>` : ""}</li>`)[0];
}
function extras(c) { const ex = Object.entries(c.extra || {}); return ex.length ? `<details style="margin-top:16px"><summary>More details from the file (${ex.length})</summary><dl class="kv" style="margin-top:8px">${ex.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl></details>` : ""; }
function openDrawer(uid, id) { cm = null; drawer = {uid, id, ro: !(isIntern() && uid === me.id)}; resetForm(); renderLayer(); }
function closeLayer() { drawer = null; cm = null; $("#layer").innerHTML = ""; if (me) update(); }
function renderLayer(quiet) {
  if (drawer) {
    const c = listOf(drawer.uid).find(x => x.id === drawer.id);
    if (!c) { closeLayer(); return; }
    $("#layer").innerHTML = `<div class="shade" data-close></div><aside class="drawer" role="dialog" aria-modal="true" aria-label="${esc(c.name)}"><div class="dh"><div class="av" style="width:46px;height:46px;font-size:16px">${esc(initials(c.name))}</div><div class="t"><h2>${esc(c.name || "No name")}</h2><div class="mute" style="font-size:14px">${contactHead(c)}</div><div class="lastcall">${ic("clock")}<span>${lastCallLine(c)}</span></div><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:10px">${starBtn(c)}${campOf(c) ? `<span class="badge">${esc(campOf(c))}</span>` : ""}</div></div><button class="btn alt sm" data-close aria-label="Close">${ic("x")}</button></div>
      <div class="dbd">${drawer.ro ? "" : `<div class="card" style="margin-bottom:18px"><h3>Log a call</h3><div id="formHost">${formHTML("Save call")}</div></div>`}<h3 style="font-size:16px;margin:4px 0 12px">Call history</h3>${history(c)}${extras(c)}${drawer.ro ? "" : `<div style="border-top:1px solid var(--line);margin-top:24px;padding-top:16px"><button class="link danger" data-delcontact>Delete this person</button><span class="mute" style="font-size:13px"> · removes them and their call history</span></div>`}</div></aside>`;
    if (!quiet) setTimeout(() => $("#layer [data-close].btn")?.focus(), 30);
  } else if (cm) renderCM();
}
function refreshLayer() {
  const a = document.activeElement; if (a && $("#layer").contains(a) && /INPUT|TEXTAREA|SELECT/.test(a.tagName)) return;
  if ($("#layer audio") || [...document.querySelectorAll("#layer .recx")].some(x => x.innerHTML)) return;
  if (drawer) { grab(); renderLayer(true); }
}
document.addEventListener("click", async e => {
  if (e.target.closest("[data-close]")) closeLayer();
  if (e.target.closest("[data-save]")) {
    const c = drawer ? mine.find(x => x.id === drawer.id) : cm ? mine.find(x => x.id === cm.ids[cm.i]) : null; if (!c || !form.s) return;
    const b = e.target.closest("[data-save]"); b.disabled = true; $("#smsg").textContent = "Saving…";
    try { await saveCall(c); resetForm(); toast("Call saved"); if (cm) { cm.done++; cm.i++; renderCM(); } else renderLayer(true); }
    catch (err) { $("#smsg").textContent = err.message; b.disabled = false; }
  }
  if (e.target.closest("[data-delcontact]") && drawer) {
    const c = mine.find(x => x.id === drawer.id); if (!c) return;
    modal(`Delete ${c.name || "this person"}?`, `<p style="margin:0">${esc(c.name || "This person")}${c.company ? ` (${esc(c.company)})` : ""} and ${c.attempts ? `their ${c.attempts} logged call${c.attempts > 1 ? "s" : ""}` : "their details"} will be removed for good.</p>`,
      async () => { await api("/contacts/" + encodeURIComponent(c.id), {method: "DELETE"}); mine = mine.filter(x => x.id !== c.id); closeLayer(); toast("Person deleted"); }, "Delete", true);
  }
  if (e.target.closest("[data-skip]")) { resetForm(); cm.i++; renderCM(); }
  if (e.target.closest("[data-prev]")) { resetForm(); cm.i = Math.max(0, cm.i - 1); renderCM(); }
});
document.addEventListener("click", async e => {
  const pl = e.target.closest("[data-play]");
  if (pl) { const id = pl.dataset.play; pl.outerHTML = `<audio controls autoplay preload="auto" src="/api/rc/calls/${encodeURIComponent(id)}/audio" style="width:100%;max-width:420px"></audio>`; return; }
  const tx = e.target.closest("[data-tx]");
  if (tx) {
    const box = document.getElementById("recx-" + tx.dataset.tx); if (!box) return;
    if (box.innerHTML) { box.innerHTML = ""; tx.textContent = "Show transcript"; return; }
    tx.disabled = true; tx.textContent = "Loading…";
    try { const r = await api("/rc/calls/" + encodeURIComponent(tx.dataset.tx)); box.innerHTML = `<div class="tx">${r.transcript ? esc(r.transcript) : "<span class=mute>No speech found.</span>"}</div><p class="mute" style="font-size:12.5px;margin:6px 0 0">Automatic transcript${r.language ? " · " + esc(r.language) : ""}${r.sttBy ? " · by " + esc(r.sttBy) : ""}. Speakers aren't labelled and some words may be wrong.</p>`; tx.textContent = "Hide transcript"; }
    catch (err) { tx.textContent = "Show transcript"; toast(err.message); }
    tx.disabled = false;
  }
});
document.addEventListener("keydown", e => { if (e.key === "Escape") { if ($("#modalBox").innerHTML) closeModal(); else if (drawer || cm) closeLayer(); } });

/* ---- call mode ---- */
function startCalling() { const Q = queue(); if (!Q.ids.length) return; drawer = null; cm = {ids: Q.ids, i: 0, done: 0}; resetForm(); renderCM(); }
function renderCM() {
  if (!cm) return;
  if (cm.i >= cm.ids.length) {
    $("#layer").innerHTML = `<div class="cm"><div class="cmh"><div class="t"><b>Call queue</b></div><button class="btn sm" data-close>Close</button></div><div class="cmb"><div class="card" style="max-width:520px;margin:40px auto;text-align:center;padding:44px 24px"><div class="ok-ic">${ic("check")}</div><h2 style="font-size:26px">Queue finished</h2><p class="mute">You logged ${cm.done} call${cm.done === 1 ? "" : "s"} in this session.</p><button class="btn pri lg" data-close style="margin-top:12px">Back to today</button></div></div></div>`; return;
  }
  const c = mine.find(x => x.id === cm.ids[cm.i]);
  if (!c) { cm.i++; renderCM(); return; }
  const isDue = c.followUp && c.followUp <= today() && !CLOSED(c);
  $("#layer").innerHTML = `<div class="cm" role="dialog" aria-modal="true" aria-label="Calling ${esc(c.name)}"><div class="cmh"><button class="btn sm" data-close aria-label="Exit">${ic("x")}</button><div class="t"><b>Calling · ${cm.i + 1} of ${cm.ids.length}</b><div class="prog"><i style="width:${cm.i / cm.ids.length * 100}%;background:var(--sky)"></i></div></div><button class="btn sm" data-prev ${cm.i ? "" : "disabled"} aria-label="Previous">${ic("left")}</button><button class="btn sm" data-skip>Skip ${ic("right")}</button></div>
    <div class="cmb"><div class="cmg">
      <div><div class="card">${isDue ? `<span class="badge b-o" style="margin-bottom:10px">Follow-up ${c.followUp < today() ? "overdue" : "due today"}</span>` : `<span class="badge" style="margin-bottom:10px">${c.attempts ? "Called before" : c.calledBefore ? "Called before (from file)" : "New contact"}</span>`}
         <span style="margin-left:6px">${starBtn(c)}</span>
        <div class="who">${esc(c.name || "No name")}</div><div class="mute" style="font-size:16px;margin-top:4px">${esc([c.company, c.city].filter(Boolean).join(" · "))}</div>${campOf(c) ? `<div class="mute" style="font-size:13.5px;margin-top:4px">Campaign: ${esc(campOf(c))}</div>` : ""}<div class="lastcall" style="justify-content:center">${ic("clock")}<span>${lastCallLine(c)}</span></div>
        ${c.phone ? `<a class="bigphone" href="tel:${esc(telOf(c.phone))}">${ic("phone")} ${esc(c.phone)}</a>` : `<p class="mute">No phone number in the file.</p>`}
        ${c.last ? `<div style="font-size:13.5px;font-weight:600;margin:6px 0 10px">Last time</div>${history({calls: (c.calls || []).slice(-2)})}` : ""}${extras(c)}</div></div>
      <div class="card"><h3>Log this call</h3><div id="formHost">${formHTML("Save & next")}</div></div>
    </div></div></div>`;
}

/* ---- modal dialogs ---- */
function modal(title, body, onSubmit, submitLabel = "Save", danger = false) {
  $("#modalBox").innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="shade" data-mclose></div><form class="box" id="mform" novalidate><h2>${esc(title)}</h2>${body}<p class="msg danger" id="mmsg" role="alert"></p><div style="display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap"><button type="button" class="btn alt" data-mclose>Cancel</button><button class="btn ${danger ? "red" : "pri"}">${esc(submitLabel)}</button></div></form></div>`;
  $("#mform").addEventListener("submit", async e => { e.preventDefault(); const b = e.submitter; b.disabled = true; $("#mmsg").textContent = ""; try { await onSubmit(new FormData(e.target)); closeModal(); } catch (err) { $("#mmsg").textContent = err.message; b.disabled = false; } });
  setTimeout(() => $("#mform input")?.focus(), 30);
}
function closeModal() { $("#modalBox").innerHTML = ""; }
document.addEventListener("click", e => { if (e.target.closest("[data-mclose]")) closeModal(); });
function accountDialog() {
  modal("Your account", `<p class="mute" style="margin:0 0 16px">Signed in as ${esc(me.username || me.email)}</p><label class="fl">Your name<input class="in" name="name" maxlength="80" value="${esc(me.name)}"></label>
    <p style="font-weight:600;margin:18px 0 8px">Change password <span class="mute" style="font-weight:400">(leave empty to keep it)</span></p><label class="fl">Current password<input class="in" type="password" name="current" autocomplete="current-password"></label><label class="fl">New password <small>at least 8 characters</small><input class="in" type="password" name="next" autocomplete="new-password"></label>`,
    async fd => {
      const name = String(fd.get("name") || "").trim();
      if (name && name !== me.name) { const r = await api("/me", {method: "PATCH", body: {name}}); me = r.user; $("#meName").textContent = me.name; $("#meAv").textContent = initials(me.name); }
      if (fd.get("next")) await api("/auth/password", {method: "POST", body: {current: fd.get("current"), next: fd.get("next")}});
      toast("Account updated"); if (page) PAGES[page].mount();
    });
}

document.addEventListener("click", e => {
  const b = e.target.closest("[data-assign]"); if (!b) return;
  const u = unmatched.find(x => x.id === b.dataset.assign); if (!u) return;
  const opts = mine.slice().sort((a, b) => (a.name || "").localeCompare(b.name || "")).map(c => `<option value="${esc(c.id)}">${esc(c.name || "No name")}${c.company ? " · " + esc(c.company) : ""}${c.phone ? " · " + esc(c.phone) : ""}</option>`).join("");
  modal("Attach recording to a contact", `<p class="mute" style="margin:0 0 14px">Call with ${esc(u.number || "unknown number")} · ${mmss(u.dur)} · ${fmtTime(u.at)}</p><label class="fl">Search<input class="in" id="asq" placeholder="Name, company or phone" autocomplete="off"></label><label class="fl">Contact<select class="in" name="contactId" id="assel" size="6">${opts}</select></label>`,
    async fd => { if (!fd.get("contactId")) throw new Error("Choose a contact."); await api("/rc/calls/" + encodeURIComponent(u.id) + "/assign", {method: "POST", body: {contactId: fd.get("contactId")}}); toast("Recording attached"); await refresh(); }, "Attach");
  $("#asq").addEventListener("input", ev => { const q = ev.target.value.toLowerCase(); for (const o of $("#assel").options) o.hidden = q && !o.textContent.toLowerCase().includes(q); });
});

function lastHint(p) { const h = p.map.last, filled = p.rows.filter(r => String(r[h] ?? "").trim()), ok = filled.filter(r => parseWhen(r.__raw?.[h], r[h])).length;
  return filled.length === ok ? `found a date in ${ok} of ${p.rows.length} rows` : `<span class="danger">${filled.length - ok} rows have a date that can't be read</span> · ${ok} OK`; }

/* ---- campaigns + priority ---- */
function campOf(c) { const fs = c.owner === me?.id ? myFiles : (tdata[c.owner]?.files || []); const f = fs.find(x => x.id === c.file); return f ? (f.campaign || f.name) : ""; }
function putContact(c) { const L = c.owner === me?.id ? mine : tdata[c.owner]?.contacts; if (!L) return; const i = L.findIndex(x => x.id === c.id); if (i >= 0) L[i] = c; }
document.addEventListener("click", async e => {
  const b = e.target.closest("[data-star]");
  if (b) {
    const id = b.dataset.star, c = (drawer ? listOf(drawer.uid) : mine).find(x => x.id === id); if (!c) return;
    b.disabled = true;
    try { const r = await api("/contacts/" + encodeURIComponent(id), {method: "PATCH", body: {priority: !c.priority}}); putContact(r.contact); toast(r.contact.priority ? "Marked high priority" : "Priority removed"); if (cm) renderCM(); else if (drawer) renderLayer(true); update(); }
    catch (err) { toast(err.message); b.disabled = false; }
  }
  const cp = e.target.closest("[data-camp]");
  if (cp) {
    const f = myFiles.find(x => x.id === cp.dataset.camp); if (!f) return;
    modal("Rename campaign", `<p class="mute" style="margin:0 0 14px">File: ${esc(f.name)} · ${f.count} people</p><label class="fl">Campaign name<input class="in" name="campaign" maxlength="120" value="${esc(f.campaign || f.name)}"></label>`,
      async fd => { const r = await api("/files/" + encodeURIComponent(f.id), {method: "PATCH", body: {campaign: String(fd.get("campaign") || "").trim()}}); f.campaign = r.campaign; toast("Campaign renamed"); PAGES[page]?.update?.(); });
  }
});

/* =============== MANAGER =============== */
const noTeam = () => `<div class="card" style="text-align:center;padding:44px 24px"><div class="drop" style="border:0;background:none;padding:0"><div class="ico">${ic("team")}</div></div><h2 style="font-size:22px">No ${lm()} yet</h2><p class="mute" style="max-width:460px;margin:8px auto 18px">Create an account for each ${l1()}. They sign in with that username and password and import their contact file.</p><button class="btn pri lg" data-adduser>${ic("plus")} Add ${l1()}</button></div>`;
PAGES.team = {
  mount() { $("#view").innerHTML = `<div class="ph"><div><h1>Team overview</h1><p>How your ${lm()} are doing.</p></div>${periodSeg("mp")}</div><div id="tb"></div>`; this.update(); },
  update() {
    document.querySelectorAll("#mp button").forEach(b => b.setAttribute("aria-pressed", b.dataset.p === ui.period));
    if (!teamLoaded) { $("#tb").innerHTML = `<div class="card empty">Loading…</div>`; return; }
    if (!team.length) { $("#tb").innerHTML = noTeam(); return; }
    const st = periodStart(ui.period), allC = team.flatMap(t => tdata[t.id]?.contacts || []), S = stats(allC, st);
    const rows = team.map(t => ({t, S: stats(tdata[t.id]?.contacts || [], st)}));
    const hot = team.flatMap(t => (tdata[t.id]?.contacts || []).filter(c => (c.interest === "Hot" || c.interest === "Warm") && !CLOSED(c)).map(c => ({c, uid: t.id}))).sort((a, b) => (b.c.interest === "Hot") - (a.c.interest === "Hot") || (b.c.value || 0) - (a.c.value || 0)).slice(0, 8);
    $("#tb").innerHTML = kpiBlock(S) + `<div class="card" style="padding:0;margin-bottom:16px;overflow:hidden"><div style="padding:18px 20px 6px"><h3 style="margin:0">${Lm()}</h3></div><div style="overflow:auto"><table><thead><tr><th>${L1()}</th><th class="num">Today</th><th class="num">Calls</th><th class="num hide-m">Pick-up</th><th class="num hide-m">Hot</th><th class="num hide-m">Meetings</th><th class="num">Deals</th><th class="num hide-m">Overdue</th><th class="hide-m">Last active</th></tr></thead><tbody>
      ${rows.map(({t, S: s}) => `<tr data-intern="${esc(t.id)}"><td><div class="pn"><div class="av">${esc(initials(t.name))}</div><div><b>${esc(t.name)}${t.active ? "" : ` <span class="badge pill-off">off</span>`}</b><small>${s.contacted}/${s.total} contacted</small></div></div></td><td class="num">${s.today}<span class="mute">/${target}</span></td><td class="num">${s.n}</td><td class="num hide-m">${pct(s.nc, s.n)}</td><td class="num hide-m">${s.hot}</td><td class="num hide-m">${s.meet}</td><td class="num">${s.deals}${s.dealsV ? `<small class="mute" style="display:block">${inr(s.dealsV)}</small>` : ""}</td><td class="num hide-m ${s.overdue ? "due" : ""}">${s.overdue}</td><td class="hide-m mute nowrap">${ago(t.lastActive)}</td></tr>`).join("")}</tbody></table></div></div>
      <div class="grid g2"><div class="card"><h3>Calls per day, whole team</h3>${daysChart(S.all)}</div><div class="card"><h3>Hottest leads</h3>${hot.length ? `<div class="rowlist">${hot.map(({c, uid}) => `<div class="r" data-id="${esc(c.id)}" data-uid="${esc(uid)}"><span class="badge ${cls(c.interest)}">${esc(c.interest)}</span><div class="t"><b>${esc(c.name)}</b><small>${esc([c.company, nameOf(uid)].filter(Boolean).join(" · "))}</small></div><span class="nowrap" style="font-weight:600">${c.value ? inr(c.value) : ""}</span></div>`).join("")}</div>` : `<p class="mute" style="margin:0">No hot or warm leads yet.</p>`}</div></div>`;
  }
};
document.addEventListener("click", e => { const r = e.target.closest("tr[data-intern],[data-intern-card]"); if (r) { sel = r.dataset.intern || r.dataset.internCard; ui.mfilter = "all"; ui.mq = ""; go("interns"); } });
PAGES.interns = {
  mount() {
    if (!sel) { $("#view").innerHTML = `<div class="ph"><div><h1>${Lm()}</h1><p>Open a person to see their full scorecard and contact sheet.</p></div><button class="btn pri" data-adduser>${ic("plus")} Add ${l1()}</button></div><div id="ib2"></div>`; }
    else { $("#view").innerHTML = `<button class="back" data-go3>${ic("left")} All ${lm()}</button><div class="ph"><div style="display:flex;gap:14px;align-items:center"><div class="av" style="width:52px;height:52px;font-size:18px" id="selAv"></div><div><h1 id="selName"></h1><p id="selSub"></p></div></div>${periodSeg("mp")}</div><div id="ib2"></div>
      <div class="ph" style="margin-top:8px"><h2 style="font-size:20px">Contact sheet</h2><a class="btn alt" href="/api/export?intern=${encodeURIComponent(sel)}" download>${ic("down")} Export CSV</a></div><div class="chips" id="mf" style="margin-bottom:12px"></div><div class="tools"><input class="in" id="mq" type="search" placeholder="Search their contacts" value="${esc(ui.mq)}" aria-label="Search"></div><div class="tbl" id="mt"></div>`;
      $("#mq").oninput = e => { ui.mq = e.target.value; ui.shown = 100; this.update(); };
      $("#mf").onclick = e => { const b = e.target.closest("[data-f]"); if (b) { ui.mfilter = b.dataset.f; ui.shown = 100; this.update(); } }; }
    this.update();
  },
  update() {
    if (!teamLoaded) { $("#ib2").innerHTML = `<div class="card empty">Loading…</div>`; return; }
    if (!sel) {
      $("#ib2").innerHTML = team.length ? `<div class="grid g3">${team.map(t => { const s = stats(tdata[t.id]?.contacts || [], periodStart("week")); return `<button class="card" data-intern-card="${esc(t.id)}" style="text-align:left;cursor:pointer"><div class="pn" style="margin-bottom:14px"><div class="av" style="width:42px;height:42px">${esc(initials(t.name))}</div><div><b style="font-size:16px">${esc(t.name)}</b><small>Active ${ago(t.lastActive)}</small></div></div><div class="stats3" style="margin:0"><div><b>${s.n}</b><span>calls this week</span></div><div><b>${s.hot}</b><span>hot leads</span></div><div><b>${s.deals}</b><span>deals</span></div></div>${s.overdue ? `<p class="due" style="margin:12px 0 0;font-size:14px">${s.overdue} follow-up${s.overdue > 1 ? "s" : ""} overdue</p>` : ""}</button>`; }).join("")}</div>` : noTeam();
      return;
    }
    const t = team.find(x => x.id === sel), d = tdata[sel];
    if (!t || !d) { $("#ib2").innerHTML = `<div class="card empty">This person was removed.</div>`; return; }
    document.querySelectorAll("#mp button").forEach(b => b.setAttribute("aria-pressed", b.dataset.p === ui.period));
    $("#selName").textContent = t.name; $("#selAv").textContent = initials(t.name);
    $("#selSub").textContent = `${t.username || t.email} · ${d.contacts.length} contacts from ${d.files.length} file${d.files.length === 1 ? "" : "s"} · active ${ago(t.lastActive)}`;
    const S = stats(d.contacts, periodStart(ui.period));
    $("#ib2").innerHTML = kpiBlock(S) + `<div class="grid g2" style="margin-bottom:16px"><div class="card"><h3>Calls per day</h3>${daysChart(S.all)}</div><div class="card"><h3>Lead quality</h3>${quality(d.contacts)}</div></div>
      <div class="grid g2" style="margin-bottom:16px"><div class="card"><h3>Latest updates</h3>${feed(S.calls, 12)}</div><div><div class="card" style="margin-bottom:16px"><h3>Why leads say no</h3>${objections(S.calls)}</div><div class="card"><h3>Campaigns</h3>${d.files.length ? d.files.map(f => { const cs = d.contacts.filter(c => c.file === f.id), n = cs.filter(c => c.attempts).length; return `<div style="margin-bottom:12px"><div style="display:flex;justify-content:space-between;gap:8px"><b>${esc(f.campaign || f.name)}</b><span class="mute">${n}/${cs.length}</span></div><div class="prog" style="margin-top:6px"><i style="width:${cs.length ? n / cs.length * 100 : 0}%"></i></div></div>`; }).join("") : `<p class="mute" style="margin:0">No files yet.</p>`}</div></div></div>`;
    $("#mf").innerHTML = FILTERS.map(([k, l, fn]) => `<button class="chip" data-f="${k}" aria-pressed="${ui.mfilter === k}">${l}<b>${d.contacts.filter(fn).length}</b></button>`).join("");
    $("#mt").innerHTML = d.contacts.length ? table(filtered(d.contacts, ui.mfilter, ui.mq, ""), sel) : `<div class="empty">This person hasn't imported any contacts yet.</div>`;
  }
};
document.addEventListener("click", e => { if (e.target.closest("[data-go3]")) { sel = ""; go("interns"); } });

/* ---- RingCentral admin panel ---- */
async function loadRc() {
  const el = $("#rcBody"); if (!el) return;
  let st; try { st = await api("/rc/status"); } catch (e) { el.textContent = e.message; return; }
  if (!st.connected) { el.innerHTML = `<p style="margin:0 0 8px">Not connected. Add <code>RC_CLIENT_ID</code>, <code>RC_CLIENT_SECRET</code> and <code>RC_JWT</code> (and <code>GROQ_API_KEY</code> for transcripts) to the server settings and restart. See the README.</p>`; return; }
  const c = st.counts || {};
  el.innerHTML = `<div class="stats3" style="margin:0 0 12px"><div><b>${c.done || 0}</b><span>transcribed</span></div><div><b>${c.pending || 0}</b><span>waiting</span></div><div><b style="${c.error ? "color:var(--ri)" : ""}">${c.error || 0}</b><span>failed</span></div></div>
    <p style="margin:0 0 6px;color:var(--ink)"><span class="dot" style="background:${st.lastError ? "var(--org)" : "var(--gi)"}"></span>${st.running ? "Syncing now…" : `Last checked ${st.lastRun ? ago(st.lastRun) : "never"}; checks every ${st.pollMinutes} min`}</p>
    ${st.lastError ? `<p class="danger" style="margin:0 0 6px;font-size:14px">${esc(st.lastError)}</p>` : ""}
    ${st.ai ? `<div style="margin:0 0 12px;font-size:13.5px;display:grid;gap:6px">${st.providers.map(p => `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span class="badge ${p.role === "main" ? "b-b" : ""}">${p.role === "main" ? "Main" : "Backup"}</span><b>${esc(p.name)}</b><span class="mute">${p.transcribed} transcribed</span>${p.limitedUntil ? `<span class="badge b-o">free limit reached, back ${fmtTime(p.limitedUntil).replace(/^Today, /, "at ")}</span>` : ""}</div>`).join("")}
      ${st.providers.length < 2 ? `<p class="mute" style="margin:2px 0 0">No backup set. Add CF_ACCOUNT_ID and CF_API_TOKEN for a free Cloudflare backup.</p>` : ""}</div>` : `<p style="margin:0 0 12px;font-size:13.5px" class="danger">No AI key set, so recordings are linked but not transcribed. Add GROQ_API_KEY.</p>`}
    <p style="margin:0 0 12px;font-size:13.5px" class="mute">Calls under ${st.minSeconds}s are skipped.</p>
    ${st.noUser ? `<p style="margin:0 0 12px;font-size:13.5px">${st.noUser} recording${st.noUser > 1 ? "s" : ""} from RingCentral users not linked to anyone in CallDesk. Set each person's extension on the <button class="link" data-go2="users" style="padding:0;min-height:0">Users</button> page.</p>` : ""}
    <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn alt sm" id="rcSync">${ic("sync")} Check now</button>${c.error ? `<button class="btn alt sm" id="rcRetry">Retry failed</button>` : ""}</div>
    ${st.errors.length ? `<details style="margin-top:10px"><summary>Recent errors</summary><ul style="font-size:13px;padding-left:18px">${st.errors.map(e => `<li>${fmtTime(e.start_time)}: ${esc(e.error || "")}</li>`).join("")}</ul></details>` : ""}`;
  $("#rcSync").onclick = async () => { try { await api("/rc/sync", {method: "POST", body: {}}); toast("Checking RingCentral…"); setTimeout(loadRc, 4000); } catch (e) { toast(e.message); } };
  if ($("#rcRetry")) $("#rcRetry").onclick = async () => { const r = await api("/rc/retry", {method: "POST", body: {}}); toast(`${r.requeued} queued again`); loadRc(); };
}

/* ---- settings + people ---- */
async function loadUsers() { try { users = (await api("/users")).users; } catch (e) {} if (page === "users") PAGES.users.update(); }
function addUserDialog(role = "intern") {
  modal("Add a user", `<label class="fl">Full name<input class="in" name="name" autocomplete="off"></label>
    <label class="fl">Username <small>they sign in with this: letters, numbers, . _ - @, no spaces (an email works too)</small><input class="in" name="username" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <label class="fl">Password <small>at least 8 characters; share it with them</small><input class="in" name="password" autocomplete="new-password"></label>
    <label class="fl">Role<select class="in" name="role"><option value="salesperson" ${role === "intern" ? "selected" : ""}>${L1()}: imports contacts and logs calls</option><option value="admin" ${role === "manager" ? "selected" : ""}>Admin: manages users and sees everyone's results</option></select></label>`,
    async fd => { await api("/users", {method: "POST", body: Object.fromEntries(fd)}); toast("User added"); await Promise.all([loadUsers(), refresh()]); }, "Add user");
}
document.addEventListener("click", e => { const b = e.target.closest("[data-adduser]"); if (b) addUserDialog(b.dataset.adduser === "admin" ? "manager" : "intern"); });
PAGES.settings = {
  mount() {
    $("#view").innerHTML = `<div class="ph"><div><h1>Settings</h1></div></div>
      <div class="grid g2"><div class="card"><h3>Team settings</h3>
        <label class="fl">What do you call your team members? <small>shown everywhere in the app, e.g. Salesperson, Sales executive, Caller</small><input class="in" id="lb1" maxlength="30" value="${L1()}"></label>
        <label class="fl">Plural <small>e.g. Salespeople</small><input class="in" id="lbm" maxlength="30" value="${Lm()}"></label>
        <label class="fl">Daily call target <small>each person's home screen shows progress toward this</small><input class="in" id="tg" type="number" min="1" max="500" value="${target}" style="width:140px"></label>
        <button class="btn pri" id="tgs">Save settings</button><p class="msg" id="tgm"></p></div>
      <div><div class="card" style="margin-bottom:16px" id="rcCard"><h3>${ic("mic")} RingCentral recordings</h3><div id="rcBody" class="mute">Loading…</div></div>
      <div class="card" style="margin-bottom:16px"><h3>Backup</h3><p class="mute" style="margin:-6px 0 14px">Download a full copy of your data (users, contacts, calls, transcripts) as one file. Keep it somewhere safe. To load it back, see "Backups" in the README.</p><a class="btn alt" href="/api/backup" download>${ic("down")} Download backup</a></div>
      <div class="card"><h3>What ${lm()} log on each call</h3><ul style="margin:0;padding-left:20px;line-height:1.8"><li><b>How the call went</b>: connected, no answer, busy, switched off, call back later, wrong number</li><li><b>Who they spoke to</b>: decision maker or staff</li><li><b>Interest</b>: hot, warm or cold</li><li><b>Next step</b>: quotation, meeting, call back, deal closed, not interested</li><li><b>Need and expected value</b>, which add up to the pipeline</li><li><b>What's holding them back</b> and <b>notes</b></li><li><b>Follow-up date</b></li></ul></div></div></div>`;
    loadRc();
    $("#tgs").onclick = async () => { try { const s = await api("/settings", {method: "PUT", body: {target: $("#tg").value, roleLabel: $("#lb1").value, roleLabelPlural: $("#lbm").value}}); applySettings(s); $("#meRole").textContent = "Admin"; renderNav(); this.mount(); toast("Settings saved"); } catch (e) { $("#tgm").textContent = e.message; } };
  }
};
function extSelect(u) {
  if (rcExts === null) return `<span class="mute">Loading…</span>`;
  if (!rcExts.length) return `<span class="mute">${esc(u.rcExtensionId || "–")}</span>`;
  return `<select class="in" data-ext="${esc(u.id)}" style="min-height:36px;padding:5px 8px;font-size:14px;width:auto;max-width:220px"><option value="">Not linked</option>${rcExts.map(e => `<option value="${esc(e.id)}" ${e.id === u.rcExtensionId ? "selected" : ""}>${esc(e.extensionNumber)} · ${esc(e.name)}</option>`).join("")}</select>`;
}
document.addEventListener("change", async e => {
  const sel = e.target.closest("[data-ext]"); if (!sel) return;
  try { await api("/users/" + sel.dataset.ext + "/rc-extension", {method: "PUT", body: {extensionId: sel.value}}); toast(sel.value ? "Extension linked. Past recordings will be matched." : "Extension unlinked"); loadUsers(); }
  catch (err) { toast(err.message); }
});
PAGES.users = {
  mount() {
    $("#view").innerHTML = `<div class="ph"><div><h1>Users</h1><p>Everyone who can sign in to CallDesk.</p></div><div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn alt" data-adduser="admin">${ic("plus")} Add admin</button><button class="btn pri" data-adduser="salesperson">${ic("plus")} Add ${l1()}</button></div></div>
      <div class="kpis" id="ucount"></div><div class="tbl" id="people"><div class="empty">Loading…</div></div>
      ${features.ringcentral ? `<p class="mute" style="font-size:13.5px;margin-top:14px"><b>RingCentral extension</b> links each person's RingCentral calls to them. It's filled in automatically when their username matches their RingCentral email.</p>` : ""}<p class="mute" style="font-size:13.5px;margin-top:14px"><b>Switch off</b> blocks sign-in but keeps their contacts and calls. <b>Remove</b> deletes the user and all their data.</p>`;
    this.update(); loadUsers();
    if (features.ringcentral && rcExts === null) api("/rc/extensions").then(r => { rcExts = r.extensions; this.update(); }).catch(() => { rcExts = []; this.update(); });
  },
  update() {
    const el = $("#people"); if (!el) return;
    const adm = users.filter(u => u.role === "manager"), sp = users.filter(u => u.role !== "manager");
    $("#ucount").innerHTML = kpi("Admins", adm.length) + kpi(Lm(), sp.length, `${sp.filter(u => u.active).length} active`) + kpi("Switched off", users.filter(u => !u.active).length);
    if (!users.length) { el.innerHTML = `<div class="empty">Loading…</div>`; return; }
    el.innerHTML = `<table class="utbl"><thead><tr><th>Name</th><th class="hide-m">Username</th><th>Role</th><th class="hide-m">Last active</th>${features.ringcentral ? `<th>RingCentral extension</th>` : ""}<th></th></tr></thead><tbody>${users.map(u => `<tr data-user="${esc(u.id)}" style="cursor:default"><td><div class="pn"><div class="av">${esc(initials(u.name))}</div><div><b>${esc(u.name)}${u.id === me.id ? " (you)" : ""}</b>${u.active ? "" : `<small>Switched off</small>`}</div></div></td><td class="hide-m">${esc(u.username || u.email)}</td><td><span class="badge ${u.role === "manager" ? "b-b" : ""}">${u.role === "manager" ? "Admin" : L1()}</span></td><td class="hide-m mute">${ago(u.lastActive)}</td>${features.ringcentral ? `<td>${extSelect(u)}</td>` : ""}
      <td style="text-align:right">${u.id === me.id ? "" : `<button class="link" data-ua="name">Edit name</button><button class="link" data-ua="pw">Reset password</button><button class="link" data-ua="toggle">${u.active ? "Switch off" : "Switch on"}</button><button class="link danger" data-ua="del">Remove</button>`}</td></tr>`).join("")}</tbody></table>`;
  }
};
document.addEventListener("click", async e => {
  const b = e.target.closest("[data-ua]"); if (!b) return;
  const u = users.find(x => x.id === b.closest("[data-user]").dataset.user); if (!u) return;
  if (b.dataset.ua === "name") modal(`Edit name`, `<label class="fl">Name<input class="in" name="name" maxlength="80" value="${esc(u.name)}"></label>`, async fd => { await api("/users/" + u.id, {method: "PATCH", body: {name: fd.get("name")}}); toast("Name updated"); await Promise.all([loadUsers(), refresh()]); });
  if (b.dataset.ua === "pw") modal(`New password for ${u.name}`, `<label class="fl">New password <small>at least 8 characters; share it with them</small><input class="in" name="password" autocomplete="off"></label>`, async fd => { await api("/users/" + u.id, {method: "PATCH", body: {password: fd.get("password")}}); toast("Password reset"); }, "Reset password");
  if (b.dataset.ua === "toggle") { try { await api("/users/" + u.id, {method: "PATCH", body: {active: !u.active}}); toast(u.active ? "Account switched off" : "Account switched on"); await Promise.all([loadUsers(), refresh()]); } catch (err) { toast(err.message); } }
  if (b.dataset.ua === "del") modal(`Remove ${u.name}?`, `<p style="margin:0 0 8px">This deletes their account and <b>all their contacts and call history</b>. It can't be undone.</p><p class="mute" style="margin:0">To keep their data, use <b>Switch off</b> instead.</p>`, async () => { await api("/users/" + u.id, {method: "DELETE"}); toast("Removed"); await Promise.all([loadUsers(), refresh()]); }, "Remove for good", true);
});

/* ---------- boot ---------- */
(async () => {
  try { const r = await api("/me", {quiet401: true}); enter(r.user); }
  catch (e) { showGate("login"); if (!/sign in/i.test(e.message)) $("#lMsg").textContent = "Can't reach the server. Check it's running."; }
})();
})();

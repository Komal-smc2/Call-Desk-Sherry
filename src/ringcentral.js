/*
 * RingCentral call recordings -> transcript -> AI summary.
 *
 * Every few minutes the server reads the company call log from RingCentral (calls that have a recording),
 * matches each call to a salesperson (by RingCentral extension) and a contact (by phone number),
 * transcribes the recording with Whisper and writes a short summary with a language model.
 * Transcription and summaries use any OpenAI-compatible API; the default is Groq's free tier.
 *
 * Everything here is optional: with no RC_* settings the rest of CallDesk works as before.
 */
const fs = require("fs");
const path = require("path");

const env = k => String(process.env[k] || "").trim();
const cfg = {
  rcServer: (env("RC_SERVER") || "https://platform.ringcentral.com").replace(/\/+$/, ""),
  rcClientId: env("RC_CLIENT_ID"),
  rcClientSecret: env("RC_CLIENT_SECRET"),
  rcJwt: env("RC_JWT"),
  pollMinutes: Math.max(2, Number(env("RC_POLL_MINUTES")) || 5),
  lookbackHours: Math.max(1, Number(env("RC_LOOKBACK_HOURS")) || 24),
  minSeconds: Math.max(0, Number(env("RC_MIN_SECONDS") || 20)),
  storeAudio: env("RC_STORE_AUDIO") === "true",
  // main provider: Groq (or any OpenAI-compatible service via AI_BASE_URL + AI_API_KEY)
  aiBase: (env("AI_BASE_URL") || "https://api.groq.com/openai/v1").replace(/\/+$/, ""),
  aiKey: env("AI_API_KEY") || env("GROQ_API_KEY"),
  // backup provider: Cloudflare Workers AI (free daily allowance)
  cfAccount: env("CF_ACCOUNT_ID"),
  cfToken: env("CF_API_TOKEN"),
  cfSttModel: env("CF_TRANSCRIBE_MODEL") || "@cf/openai/whisper-large-v3-turbo",
  cfLlmModel: env("CF_SUMMARY_MODEL") || "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  sttModel: env("TRANSCRIBE_MODEL") || "whisper-large-v3",
  sttLanguage: env("TRANSCRIBE_LANGUAGE"),           // e.g. "hi" or "en"; empty = auto-detect
  llmModel: env("SUMMARY_MODEL") || "llama-3.3-70b-versatile",
  llmFallback: env("SUMMARY_FALLBACK_MODEL") || "llama-3.1-8b-instant",
};
const rcOn = () => !!(cfg.rcClientId && cfg.rcClientSecret && cfg.rcJwt);
const aiOn = () => !!(cfg.aiKey || (cfg.cfAccount && cfg.cfToken));
const last10 = p => String(p || "").replace(/\D/g, "").slice(-10);

module.exports = function ringcentral({ app, db, auth, managerOnly, h, dataDir }) {
  // tables (rc_calls, users.rc_extension_id) are created by src/db.js
  const audioDir = path.join(dataDir, "recordings");
  const now = () => new Date().toISOString();
  const getSetting = async k => (await db.get("SELECT value FROM settings WHERE key = ?", [k]))?.value;
  const setSetting = (k, v) => db.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [k, String(v)]);
  const state = { running: false, lastError: "", lastRun: "" };
  const log = (...a) => console.log("[ringcentral]", ...a);

  /* ---------- RingCentral auth ---------- */
  let token = null, tokenExp = 0;
  async function rcToken() {
    if (token && Date.now() < tokenExp - 60e3) return token;
    const r = await fetch(cfg.rcServer + "/restapi/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: "Basic " + Buffer.from(cfg.rcClientId + ":" + cfg.rcClientSecret).toString("base64") },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: cfg.rcJwt }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error("RingCentral sign-in failed: " + (j.error_description || j.message || r.status));
    token = j.access_token; tokenExp = Date.now() + (Number(j.expires_in) || 3600) * 1000;
    return token;
  }
  // the RingCentral access token is only ever sent to RingCentral's own servers
  const rcHost = (() => { try { return new URL(cfg.rcServer).hostname; } catch (e) { return ""; } })();
  const isRcUrl = u => { try { const h = new URL(u).hostname; return h === rcHost || h === "ringcentral.com" || h.endsWith(".ringcentral.com") || (h === "localhost" && rcHost === "localhost"); } catch (e) { return false; } };
  async function rcGet(urlOrPath, raw) {
    const url = /^https?:/.test(urlOrPath) ? urlOrPath : cfg.rcServer + urlOrPath;
    if (!isRcUrl(url)) throw new Error("Refusing to send the RingCentral token to " + url.slice(0, 60));
    for (let i = 0; i < 3; i++) {
      const r = await fetch(url, { headers: { Authorization: "Bearer " + (await rcToken()) } });
      if (r.status === 401) { token = null; continue; }
      if (r.status === 429) { const wait = (Number(r.headers.get("retry-after")) || 60) * 1000; log(`rate limited, waiting ${wait / 1000}s`); await sleep(Math.min(wait, 70e3)); continue; }
      if (!r.ok) { const t = await r.text().catch(() => ""); throw new Error(`RingCentral ${r.status}: ${t.slice(0, 200)}`); }
      return raw ? r : r.json();
    }
    throw new Error("RingCentral request kept failing");
  }

  /* ---------- matching ---------- */
  const userForExt = async extId => extId ? (await db.get("SELECT id FROM users WHERE rc_extension_id = ? AND active = 1", [String(extId)]))?.id || null : null;
  const phoneCache = new Map();   // userId -> [{id, keys}] for one sync run
  async function contactFor(userId, number) {
    const n = last10(number); if (!userId || n.length < 7) return null;
    // compare the last 10 digits of the stored phone with the caller's number
    if (!phoneCache.has(userId)) {
      const list = (await db.all("SELECT id, phone FROM contacts WHERE user_id = ? AND phone != ''", [userId]))
        .map(c => ({ id: c.id, keys: String(c.phone).split(/[,/;]| or /i).map(last10) }));
      phoneCache.set(userId, list);
    }
    return phoneCache.get(userId).find(c => c.keys.includes(n))?.id || null;
  }
  // link a recording to the call the salesperson logged for that contact around the same time
  async function linkLoggedCall(rc) {
    if (!rc.contact_id || rc.call_id) return;
    const start = new Date(rc.start_time).getTime(), end = start + (rc.duration || 0) * 1000;
    const taken = new Set((await db.all("SELECT call_id FROM rc_calls WHERE contact_id = ? AND call_id IS NOT NULL", [rc.contact_id])).map(r => r.call_id));
    const cands = (await db.all("SELECT id, at FROM calls WHERE contact_id = ? AND user_id = ?", [rc.contact_id, rc.user_id]))
      .filter(c => !taken.has(c.id)).map(c => ({ id: c.id, t: new Date(c.at).getTime() }))
      .filter(c => c.t >= start - 15 * 60e3 && c.t <= end + 6 * 3600e3)   // logged up to 15 min before (dialling) to 6 h after
      .sort((a, b) => Math.abs(a.t - end) - Math.abs(b.t - end));
    if (cands[0]) await db.run("UPDATE rc_calls SET call_id = ?, updated_at = ? WHERE id = ?", [cands[0].id, now(), rc.id]);
  }
  async function rematch() {
    phoneCache.clear();
    for (const rc of await db.all("SELECT * FROM rc_calls WHERE user_id IS NULL OR contact_id IS NULL OR call_id IS NULL")) {
      const uid = rc.user_id || await userForExt(rc.extension_id);
      const cid = rc.contact_id || await contactFor(uid, rc.customer_number);
      if (uid !== rc.user_id || cid !== rc.contact_id) await db.run("UPDATE rc_calls SET user_id = ?, contact_id = ?, updated_at = ? WHERE id = ?", [uid, cid, now(), rc.id]);
      await linkLoggedCall({ ...rc, user_id: uid, contact_id: cid });
    }
    phoneCache.clear();
  }
  // called by the main server right after a salesperson logs a call
  async function onCallLogged(callRow) {
    const rc = await db.get("SELECT * FROM rc_calls WHERE contact_id = ? AND user_id = ? AND call_id IS NULL ORDER BY start_time DESC LIMIT 1", [callRow.contact_id, callRow.user_id]);
    if (rc) await linkLoggedCall(rc);
  }

  /* ---------- sync the call log ---------- */
  async function autoMapExtensions() {
    const unmapped = await db.all("SELECT id, email FROM users WHERE rc_extension_id IS NULL OR rc_extension_id = ''");
    if (!unmapped.length) return;
    const exts = await listExtensions();
    for (const u of unmapped) {
      const hit = exts.find(e => e.email && e.email.toLowerCase() === String(u.email).toLowerCase());
      if (hit && !(await db.get("SELECT 1 AS x FROM users WHERE rc_extension_id = ?", [hit.id]))) {
        await db.run("UPDATE users SET rc_extension_id = ? WHERE id = ?", [hit.id, u.id]);
        log(`matched user ${u.email} to RingCentral extension ${hit.extensionNumber}`);
      }
    }
  }
  let extCache = { at: 0, list: [] };
  async function listExtensions() {
    if (Date.now() - extCache.at < 10 * 60e3) return extCache.list;
    const out = [];
    let url = "/restapi/v1.0/account/~/extension?type=User&perPage=1000";
    while (url) {
      const j = await rcGet(url);
      for (const e of j.records || []) out.push({ id: String(e.id), extensionNumber: e.extensionNumber || "", name: e.name || [e.contact?.firstName, e.contact?.lastName].filter(Boolean).join(" "), email: e.contact?.email || "", status: e.status });
      url = j.navigation?.nextPage?.uri || null;
    }
    extCache = { at: Date.now(), list: out };
    return out;
  }
  async function syncCallLog() {
    const lastSync = await getSetting("rc_last_sync");
    // look back 3 hours past the last check, so nothing is missed if the app was asleep or restarting
    const from = lastSync ? new Date(new Date(lastSync).getTime() - 3 * 3600e3) : new Date(Date.now() - cfg.lookbackHours * 3600e3);
    const started = now();
    let url = `/restapi/v1.0/account/~/call-log?view=Detailed&withRecording=true&type=Voice&perPage=250&dateFrom=${encodeURIComponent(from.toISOString())}`;
    let added = 0;
    phoneCache.clear();
    while (url) {
      const j = await rcGet(url);
      for (const r of j.records || []) {
        if (!r.recording?.contentUri) continue;
        if (await db.get("SELECT 1 AS x FROM rc_calls WHERE id = ?", [String(r.id)])) continue;   // already have it
        const out = r.direction === "Outbound";
        const me = out ? r.from : r.to, them = out ? r.to : r.from;
        // the salesperson's extension: from the call party, or from the first leg that names one
        const extId = String(me?.extensionId || (r.legs || []).map(l => (out ? l.from : l.to)?.extensionId).find(Boolean) || r.extension?.id || "");
        const uid = await userForExt(extId);
        const short = (Number(r.duration) || 0) < cfg.minSeconds, t = now();
        const row = {
          id: String(r.id), session_id: String(r.sessionId || ""), extension_id: extId, user_id: uid,
          contact_id: await contactFor(uid, them?.phoneNumber), direction: r.direction || "", from_number: r.from?.phoneNumber || "", to_number: r.to?.phoneNumber || "",
          customer_number: them?.phoneNumber || "", customer_name: them?.name || "", start_time: r.startTime, duration: Number(r.duration) || 0, result: r.result || "",
          recording_id: String(r.recording.id || ""), content_uri: r.recording.contentUri,
          status: short ? "skipped" : "pending", error: short ? `Shorter than ${cfg.minSeconds}s` : null,
        };
        const res = await db.run(`INSERT INTO rc_calls (id, session_id, extension_id, user_id, contact_id, direction, from_number, to_number, customer_number, customer_name,
          start_time, duration, result, recording_id, content_uri, status, error, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (id) DO NOTHING`,
          [row.id, row.session_id, row.extension_id, row.user_id, row.contact_id, row.direction, row.from_number, row.to_number, row.customer_number, row.customer_name,
           row.start_time, row.duration, row.result, row.recording_id, row.content_uri, row.status, row.error, t, t]);
        if (res.changes) { added++; await linkLoggedCall(row); }
      }
      url = j.navigation?.nextPage?.uri || null;
    }
    phoneCache.clear();
    await setSetting("rc_last_sync", started);
    return added;
  }

  /* ---------- transcription + summary: main provider, then backup ---------- */
  const fmtTs = t => { const m = Math.floor(t / 60), x = Math.floor(t % 60); return `${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}`; };
  const segText = (segs, text) => Array.isArray(segs) && segs.length ? segs.map(g => `[${fmtTs(Number(g.start) || 0)}] ${String(g.text).trim()}`).join("\n") : String(text || "").trim();
  const SYS = `You summarise sales phone calls for a sales manager. The transcript comes from automatic speech recognition, may mix Hindi and English, and does not label who is speaking (one side is the salesperson from our company, the other is the customer). Reply in English with JSON only:
{"summary": "2-4 short sentences: what the customer needs, what was agreed, any objection",
 "interest": "Hot" | "Warm" | "Cold" | "Unclear",
 "next_step": "one short phrase, e.g. Send quotation by Friday, or empty",
 "key_points": ["up to 4 short facts: budget, quantity, timeline, competitor, best time to call"]}
Do not invent facts that are not in the transcript. If the call has no real conversation (voicemail, wrong number, silence), say so in the summary and use "Unclear".`;
  async function httpJson(url, init, who) {
    let r;
    try { r = await fetch(url, init); } catch (e) { const er = new Error(`${who}: network error (${e.message})`); er.retryable = true; throw er; }
    const j = await r.json().catch(() => ({}));
    const msg = j.error?.message || j.errors?.[0]?.message || (typeof j.error === "string" ? j.error : "") || JSON.stringify(j).slice(0, 200);
    if (r.status === 429 || /quota|rate.?limit|neurons|allocation/i.test(r.ok ? "" : msg)) {
      const e = new Error(`${who}: free limit reached`); e.rateLimited = true; e.retryAfter = Number(r.headers.get("retry-after")) || 0; throw e;
    }
    if (!r.ok) { const e = new Error(`${who} ${r.status}: ${msg}`); e.status = r.status; throw e; }
    return j;
  }
  const parseSummary = txt => {
    let o; try { o = JSON.parse(txt); } catch (e) { const m = String(txt).match(/\{[\s\S]*\}/); try { o = m ? JSON.parse(m[0]) : null; } catch (e2) {} }
    if (!o) o = { summary: String(txt).slice(0, 800) };
    return {
      summary: String(o.summary || "").slice(0, 1200),
      interest: ["Hot", "Warm", "Cold", "Unclear"].includes(o.interest) ? o.interest : "Unclear",
      next_step: String(o.next_step || "").slice(0, 200),
      key_points: Array.isArray(o.key_points) ? o.key_points.slice(0, 4).map(x => String(x).slice(0, 200)) : [],
    };
  };

  const providers = [];
  if (cfg.aiKey) {
    const isGroq = /groq\.com/.test(cfg.aiBase), name = isGroq ? "Groq" : (cfg.aiBase.match(/\/\/([^/]+)/) || [, "AI"])[1];
    const H = { Authorization: "Bearer " + cfg.aiKey };
    providers.push({
      name, maxBytes: isGroq ? 25 * 1024 * 1024 : 100 * 1024 * 1024, stt: cfg.sttModel, llm: cfg.llmModel,
      async transcribe(buf, mime) {
        const fd = new FormData();
        fd.append("file", new Blob([buf], { type: mime || "audio/mpeg" }), "call." + (/wav/.test(mime) ? "wav" : /ogg/.test(mime) ? "ogg" : "mp3"));
        fd.append("model", cfg.sttModel); fd.append("response_format", "verbose_json"); fd.append("temperature", "0");
        if (cfg.sttLanguage) fd.append("language", cfg.sttLanguage);
        const j = await httpJson(cfg.aiBase + "/audio/transcriptions", { method: "POST", headers: H, body: fd }, name);
        return { text: segText(j.segments, j.text), language: j.language || cfg.sttLanguage || "" };
      },
      async summarize(user) {
        let last;
        for (const model of [cfg.llmModel, cfg.llmFallback]) {
          try {
            const j = await httpJson(cfg.aiBase + "/chat/completions", { method: "POST", headers: { ...H, "Content-Type": "application/json" },
              body: JSON.stringify({ model, temperature: 0.2, max_tokens: 500, response_format: { type: "json_object" }, messages: [{ role: "system", content: SYS }, { role: "user", content: user }] }) }, name);
            return parseSummary(j.choices?.[0]?.message?.content || "{}");
          } catch (e) { last = e; if (e.rateLimited || (e.status && ![400, 404].includes(e.status))) throw e; }   // try the smaller model only if the big one is unavailable
        }
        throw last;
      },
    });
  }
  if (cfg.cfAccount && cfg.cfToken) {
    const base = `${(env("CF_API_BASE") || "https://api.cloudflare.com/client/v4").replace(/\/+$/, "")}/accounts/${encodeURIComponent(cfg.cfAccount)}/ai`;
    const H = { Authorization: "Bearer " + cfg.cfToken, "Content-Type": "application/json" };
    providers.push({
      name: "Cloudflare", maxBytes: 20 * 1024 * 1024, stt: cfg.cfSttModel, llm: cfg.cfLlmModel,
      async transcribe(buf) {
        const body = { audio: buf.toString("base64") }; if (cfg.sttLanguage) body.language = cfg.sttLanguage;
        const j = await httpJson(`${base}/run/${cfg.cfSttModel}`, { method: "POST", headers: H, body: JSON.stringify(body) }, "Cloudflare");
        const r = j.result || {};
        return { text: segText(r.segments, r.text), language: r.transcription_info?.language || cfg.sttLanguage || "" };
      },
      async summarize(user) {
        const j = await httpJson(`${base}/v1/chat/completions`, { method: "POST", headers: H,
          body: JSON.stringify({ model: cfg.cfLlmModel, temperature: 0.2, max_tokens: 500, messages: [{ role: "system", content: SYS }, { role: "user", content: user }] }) }, "Cloudflare");
        return parseSummary(j.choices?.[0]?.message?.content || j.result?.response || "{}");
      },
    });
  }
  for (const p of providers) p.coolUntil = {};   // per task: transcription and summary have separate free limits
  // try each provider in order; one that hit its free limit is skipped until it cools down
  async function withFallback(task, fn) {
    const errs = []; let allLimited = true;
    for (const [i, p] of providers.entries()) {
      const more = i < providers.length - 1;
      if (Date.now() < (p.coolUntil[task] || 0)) { errs.push(`${p.name}: free limit reached`); continue; }
      try { return { value: await fn(p), provider: p.name }; }
      catch (e) {
        errs.push(e.message);
        if (e.rateLimited) { p.coolUntil[task] = Date.now() + (e.retryAfter ? Math.max(60, e.retryAfter) : 600) * 1000; log(`${p.name} ${task}: free limit reached${more ? ", using backup" : ""}`); }
        else { allLimited = false; log(`${p.name} ${task} failed: ${e.message}${more ? ", trying backup" : ""}`); }
      }
    }
    const e = new Error(errs.join(" · ") || "No AI provider set"); e.rateLimited = allLimited && errs.length > 0; throw e;
  }

  async function processOne(rc) {
    const res = await rcGet(rc.content_uri, true);
    const mime = (res.headers.get("content-type") || "audio/mpeg").split(";")[0];
    const buf = Buffer.from(await res.arrayBuffer());
    if (cfg.storeAudio) {
      fs.mkdirSync(audioDir, { recursive: true });
      const p = path.join(audioDir, rc.id.replace(/[^\w-]/g, "_") + (/wav/.test(mime) ? ".wav" : ".mp3"));
      fs.writeFileSync(p, buf);
      await db.run("UPDATE rc_calls SET audio_path = ? WHERE id = ?", [p, rc.id]);
    }
    if (!aiOn()) { await db.run("UPDATE rc_calls SET status = 'done', error = 'No AI key set: recording only', updated_at = ? WHERE id = ?", [now(), rc.id]); return; }
    if (!providers.some(p => buf.length <= p.maxBytes)) { await db.run("UPDATE rc_calls SET status = 'skipped', error = 'Recording is too large for the free transcription services', updated_at = ? WHERE id = ?", [now(), rc.id]); return; }
    // keep a finished transcript if only the summary failed last time
    let text = rc.transcript, language = rc.language, sttBy = rc.stt_provider;
    if (!text) {
      const t = await withFallback("transcription", p => { if (buf.length > p.maxBytes) { const e = new Error(`${p.name}: file too large`); throw e; } return p.transcribe(buf, mime); });
      text = t.value.text; language = t.value.language; sttBy = t.provider;
      await db.run("UPDATE rc_calls SET transcript = ?, language = ?, stt_provider = ?, updated_at = ? WHERE id = ?", [text, language, sttBy, now(), rc.id]);
    }
    const contact = rc.contact_id ? await db.get("SELECT name, company FROM contacts WHERE id = ?", [rc.contact_id]) : null;
    let s, llmBy = null;
    if (text) {
      const user = `Call: ${rc.direction || "call"} with ${contact?.name || rc.customer_name || "a customer"}${contact?.company ? " (" + contact.company + ")" : ""}, ${Math.round((rc.duration || 0) / 60 * 10) / 10} min.\n\nTranscript:\n${text.slice(0, 24000)}`;
      const r = await withFallback("summary", p => p.summarize(user)); s = r.value; llmBy = r.provider;
    } else s = { summary: "No speech found in the recording.", interest: "Unclear", next_step: "", key_points: [] };
    await db.run("UPDATE rc_calls SET status = 'done', error = NULL, summary = ?, ai = ?, llm_provider = ?, updated_at = ? WHERE id = ?",
      [s.summary, JSON.stringify(s), llmBy, now(), rc.id]);
  }
  async function processQueue(maxItems = 30) {
    // only calls that belong to a CallDesk salesperson are transcribed, to save the free quota
    const rows = await db.all("SELECT * FROM rc_calls WHERE status = 'pending' AND user_id IS NOT NULL ORDER BY start_time LIMIT ?", [maxItems]);
    let done = 0;
    for (const rc of rows) {
      try { await processOne(rc); done++; }
      catch (e) {
        if (e.rateLimited) { state.lastError = "All AI services hit their free limit. Waiting to continue: " + e.message; log(state.lastError); break; }
        const attempts = rc.attempts + 1;
        await db.run("UPDATE rc_calls SET attempts = ?, status = ?, error = ?, updated_at = ? WHERE id = ?", [attempts, attempts >= 3 ? "error" : "pending", e.message.slice(0, 300), now(), rc.id]);
        log(`call ${rc.id}: ${e.message}`);
      }
      await sleep(3500);   // stay well under 20 requests a minute
    }
    return done;
  }
  async function tick() {
    if (!rcOn() || state.running) return;
    state.running = true;
    try {
      await autoMapExtensions().catch(e => log("extension list:", e.message));
      const added = await syncCallLog();
      await rematch();
      state.lastError = "";
      const done = await processQueue();   // sets lastError if every AI service is at its free limit
      if (added || done) log(`synced: ${added} new recordings, ${done} transcribed`);
    } catch (e) { state.lastError = e.message; log(e.message); }
    finally { state.running = false; state.lastRun = now(); await setSetting("rc_last_run", state.lastRun).catch(() => {}); }
  }
  // called by the server once the database is ready
  async function start() {
    state.lastRun = (await getSetting("rc_last_run").catch(() => "")) || "";
    if (!rcOn()) return;
    log(`on: checking RingCentral every ${cfg.pollMinutes} min${aiOn() ? `, AI: ${providers.map(p => p.name).join(" then ")}` : " (no AI key: recordings only, no transcripts)"}`);
    if (cfg.storeAudio && process.env.RENDER === "true" && !fs.existsSync("/var/data")) log("WARNING: RC_STORE_AUDIO=true but there is no persistent disk, so stored recordings are lost on each deploy. Leave it false (recordings play from RingCentral).");
    setTimeout(tick, 15e3);
    setInterval(tick, cfg.pollMinutes * 60e3).unref();
  }

  /* ---------- data for the app ---------- */
  // light list per contact, merged into contact payloads; transcripts load on demand
  async function recordingsFor(userIds, onlyContactId) {
    if (!userIds.length) return new Map();
    const ph = userIds.map(() => "?").join(",");
    const cols = "id, contact_id, call_id, direction, start_time, duration, status, error, summary, ai";
    const rows = onlyContactId
      ? await db.all(`SELECT ${cols} FROM rc_calls WHERE contact_id = ? ORDER BY start_time`, [onlyContactId])
      : await db.all(`SELECT ${cols} FROM rc_calls WHERE contact_id IS NOT NULL AND user_id IN (${ph}) ORDER BY start_time`, userIds);
    const m = new Map();
    for (const r of rows) {
      let ai = null; try { ai = r.ai ? JSON.parse(r.ai) : null; } catch (e) {}
      if (!m.has(r.contact_id)) m.set(r.contact_id, []);
      m.get(r.contact_id).push({ id: r.id, callId: r.call_id, dir: r.direction, at: r.start_time, dur: r.duration, status: r.status, error: r.error || "", summary: r.summary || "", ai });
    }
    return m;
  }
  const canSee = (req, rc) => rc && (req.user.role === "manager" || rc.user_id === req.user.id);
  const getRc = id => db.get("SELECT * FROM rc_calls WHERE id = ?", [id]);

  app.get("/api/rc/calls/:id", auth, h(async (req, res) => {
    const rc = await getRc(req.params.id);
    if (!canSee(req, rc)) return res.status(404).json({ error: "Recording not found." });
    let ai = null; try { ai = rc.ai ? JSON.parse(rc.ai) : null; } catch (e) {}
    res.json({ id: rc.id, at: rc.start_time, dur: rc.duration, dir: rc.direction, number: rc.customer_number, status: rc.status, error: rc.error, transcript: rc.transcript || "", language: rc.language || "", sttBy: rc.stt_provider || "", llmBy: rc.llm_provider || "", summary: rc.summary || "", ai });
  }));
  app.get("/api/rc/calls/:id/audio", auth, h(async (req, res) => {
    const rc = await getRc(req.params.id);
    if (!canSee(req, rc)) return res.status(404).json({ error: "Recording not found." });
    if (rc.audio_path && fs.existsSync(rc.audio_path)) return res.sendFile(rc.audio_path);
    if (!rcOn()) return res.status(503).json({ error: "RingCentral is not connected." });
    try {
      // stream straight from RingCentral (passes Range so the player can seek)
      if (!isRcUrl(rc.content_uri)) return res.status(400).json({ error: "Unexpected recording address." });
      const headers = { Authorization: "Bearer " + (await rcToken()) };
      if (req.headers.range) headers.Range = req.headers.range;
      const r = await fetch(rc.content_uri, { headers });
      if (!r.ok && r.status !== 206) return res.status(r.status === 404 ? 404 : 502).json({ error: r.status === 404 ? "RingCentral no longer has this recording." : "Couldn't load the recording from RingCentral." });
      res.status(r.status);
      for (const k of ["content-type", "content-length", "content-range", "accept-ranges"]) { const v = r.headers.get(k); if (v) res.set(k, v); }
      res.set("Cache-Control", "private, max-age=3600");
      const reader = r.body.getReader();
      req.on("close", () => reader.cancel().catch(() => {}));
      for (;;) { const { done, value } = await reader.read(); if (done) break; if (!res.write(Buffer.from(value))) await new Promise(ok => res.once("drain", ok)); }
      res.end();
    } catch (e) { if (!res.headersSent) res.status(502).json({ error: "Couldn't load the recording from RingCentral." }); else res.end(); }
  }));

  /* ---------- admin ---------- */
  app.get("/api/rc/status", auth, managerOnly, h(async (req, res) => {
    const counts = Object.fromEntries((await db.all("SELECT status, COUNT(*) AS n FROM rc_calls GROUP BY status")).map(r => [r.status, r.n]));
    const noUser = (await db.get("SELECT COUNT(*) AS n FROM rc_calls WHERE user_id IS NULL")).n;
    const unmatched = await db.all(`SELECT r.id, r.start_time, r.duration, r.direction, r.customer_number, r.customer_name, r.status, u.name AS user_name, r.user_id
      FROM rc_calls r LEFT JOIN users u ON u.id = r.user_id WHERE r.contact_id IS NULL ORDER BY r.start_time DESC LIMIT 40`);
    const errors = await db.all("SELECT id, start_time, error FROM rc_calls WHERE status = 'error' ORDER BY updated_at DESC LIMIT 10");
    const provs = [];
    for (const [i, p] of providers.entries()) provs.push({ name: p.name, role: i ? "backup" : "main", stt: p.stt, llm: p.llm,
      limitedUntil: (t => t > Date.now() ? new Date(t).toISOString() : "")(Math.max(p.coolUntil.transcription || 0, p.coolUntil.summary || 0)),
      transcribed: (await db.get("SELECT COUNT(*) AS n FROM rc_calls WHERE stt_provider = ?", [p.name])).n });
    res.json({ connected: rcOn(), ai: aiOn(), running: state.running, lastRun: state.lastRun, lastSync: (await getSetting("rc_last_sync")) || "", lastError: state.lastError,
      pollMinutes: cfg.pollMinutes, minSeconds: cfg.minSeconds, storeAudio: cfg.storeAudio, sttModel: cfg.sttModel, llmModel: cfg.llmModel,
      providers: provs, counts, noUser, unmatched, errors });
  }));
  app.post("/api/rc/sync", auth, managerOnly, (req, res) => {
    if (!rcOn()) return res.status(400).json({ error: "RingCentral isn't connected. Add RC_CLIENT_ID, RC_CLIENT_SECRET and RC_JWT." });
    if (state.running) return res.json({ started: false, message: "A sync is already running." });
    tick();
    res.json({ started: true });
  });
  app.post("/api/rc/retry", auth, managerOnly, h(async (req, res) => {
    const r = await db.run("UPDATE rc_calls SET status = 'pending', attempts = 0, error = NULL WHERE status = 'error'");
    res.json({ requeued: r.changes });
  }));
  app.get("/api/rc/extensions", auth, managerOnly, async (req, res) => {
    if (!rcOn()) return res.json({ extensions: [] });
    try { res.json({ extensions: await listExtensions() }); }
    catch (e) { res.status(502).json({ error: "Couldn't load extensions from RingCentral: " + e.message }); }
  });
  app.put("/api/users/:id/rc-extension", auth, managerOnly, h(async (req, res) => {
    const u = await db.get("SELECT id FROM users WHERE id = ?", [req.params.id]);
    if (!u) return res.status(404).json({ error: "No such person." });
    const ext = String(req.body.extensionId || "").trim() || null;
    if (ext) await db.run("UPDATE users SET rc_extension_id = NULL WHERE rc_extension_id = ? AND id != ?", [ext, u.id]);
    await db.run("UPDATE users SET rc_extension_id = ? WHERE id = ?", [ext, u.id]);
    await rematch();
    res.json({ ok: true });
  }));
  // a salesperson's own recordings that didn't match any of their contacts
  app.get("/api/rc/unmatched", auth, h(async (req, res) => {
    const rows = await db.all(`SELECT id, start_time, duration, direction, customer_number, customer_name, status, summary FROM rc_calls
      WHERE user_id = ? AND contact_id IS NULL ORDER BY start_time DESC LIMIT 50`, [req.user.id]);
    res.json({ calls: rows.map(r => ({ id: r.id, at: r.start_time, dur: r.duration, dir: r.direction, number: r.customer_number, name: r.customer_name, status: r.status, summary: r.summary || "" })) });
  }));
  // a salesperson (or admin) attaches an unmatched recording to a contact
  app.post("/api/rc/calls/:id/assign", auth, h(async (req, res) => {
    const rc = await getRc(req.params.id);
    if (!rc || (req.user.role !== "manager" && rc.user_id !== req.user.id)) return res.status(404).json({ error: "Recording not found." });
    const c = await db.get("SELECT id, user_id FROM contacts WHERE id = ?", [String(req.body.contactId || "")]);
    if (!c || (req.user.role !== "manager" && c.user_id !== req.user.id)) return res.status(404).json({ error: "Contact not found." });
    await db.run("UPDATE rc_calls SET contact_id = ?, user_id = ?, call_id = NULL, updated_at = ? WHERE id = ?", [c.id, c.user_id, now(), rc.id]);
    await linkLoggedCall({ ...rc, contact_id: c.id, user_id: c.user_id, call_id: null });
    res.json({ ok: true });
  }));

  return { recordingsFor, onCallLogged, start, enabled: rcOn };
};

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

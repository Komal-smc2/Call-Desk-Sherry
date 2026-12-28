/*
 * Database access for CallDesk.
 *
 *   DATABASE_URL set   -> PostgreSQL (Supabase in production)
 *   DATABASE_URL empty -> a local SQLite file (DB_PATH, default ./data/calldesk.db), handy on your own computer
 *
 * Both are used through the same small async interface, with "?" placeholders:
 *   await db.get(sql, params)   first row or undefined
 *   await db.all(sql, params)   all rows
 *   await db.run(sql, params)   { changes }
 *   await db.tx(async t => { await t.run(...) })   transaction; t has get/all/run
 *   await db.insertMany(table, columns, rows)        fast multi-row insert
 */
require("./env");
const fs = require("fs");
const path = require("path");

const TABLES = ["users", "sessions", "files", "contacts", "calls", "settings", "rc_calls"];

// one schema, written for both engines ({REAL} becomes DOUBLE PRECISION on Postgres)
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  pass_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('manager','intern')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  last_active TEXT,
  rc_extension_id TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS contacts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  row INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  extra TEXT NOT NULL DEFAULT '{}',
  attempts INTEGER NOT NULL DEFAULT 0,
  interest TEXT NOT NULL DEFAULT '',
  next TEXT NOT NULL DEFAULT '',
  follow_up TEXT NOT NULL DEFAULT '',
  value {REAL} NOT NULL DEFAULT 0,
  objection TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS calls (
  id TEXT PRIMARY KEY,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  s TEXT NOT NULL,
  w TEXT NOT NULL DEFAULT '',
  i TEXT NOT NULL DEFAULT '',
  x TEXT NOT NULL DEFAULT '',
  req TEXT NOT NULL DEFAULT '',
  v {REAL} NOT NULL DEFAULT 0,
  obj TEXT NOT NULL DEFAULT '',
  n TEXT NOT NULL DEFAULT '',
  f TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rc_calls (
  id TEXT PRIMARY KEY,
  session_id TEXT, extension_id TEXT,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  contact_id TEXT REFERENCES contacts(id) ON DELETE SET NULL,
  call_id TEXT REFERENCES calls(id) ON DELETE SET NULL,
  direction TEXT, from_number TEXT, to_number TEXT, customer_number TEXT, customer_name TEXT,
  start_time TEXT NOT NULL, duration INTEGER NOT NULL DEFAULT 0, result TEXT,
  recording_id TEXT, content_uri TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  error TEXT, attempts INTEGER NOT NULL DEFAULT 0,
  transcript TEXT, language TEXT, summary TEXT, ai TEXT, audio_path TEXT,
  stt_provider TEXT, llm_provider TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_contacts_user ON contacts(user_id);
CREATE INDEX IF NOT EXISTS idx_contacts_file ON contacts(file_id);
CREATE INDEX IF NOT EXISTS idx_calls_contact ON calls(contact_id);
CREATE INDEX IF NOT EXISTS idx_calls_user ON calls(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_rc_contact ON rc_calls(contact_id);
CREATE INDEX IF NOT EXISTS idx_rc_user ON rc_calls(user_id);
CREATE INDEX IF NOT EXISTS idx_rc_status ON rc_calls(status);
`;
// columns added after the first release (older databases get them on start-up)
const LATER_COLUMNS = [
  ["users", "rc_extension_id", "TEXT"],
  ["rc_calls", "stt_provider", "TEXT"],
  ["rc_calls", "llm_provider", "TEXT"],
  ["files", "campaign", "TEXT NOT NULL DEFAULT ''"],
  ["contacts", "priority", "INTEGER NOT NULL DEFAULT 0"],
  ["contacts", "last_called_at", "TEXT NOT NULL DEFAULT ''"],
];

const DATABASE_URL = String(process.env.DATABASE_URL || "").trim();
let db;

if (DATABASE_URL) {
  /* ---------------- PostgreSQL / Supabase ---------------- */
  const { Pool, types } = require("pg");
  types.setTypeParser(20, v => parseInt(v, 10));      // COUNT(*) and other bigints come back as numbers
  types.setTypeParser(1700, v => parseFloat(v));      // numeric
  let url;
  try { url = new URL(DATABASE_URL); } catch (e) {
    throw new Error("DATABASE_URL isn't a valid connection string. If your database password has symbols like @ # / ? %, reset it in Supabase to letters and numbers only, or percent-encode them.");
  }
  // SSL is set below; drop sslmode from the URL so the two can't disagree
  url.searchParams.delete("sslmode");
  const local = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  const ssl = process.env.DATABASE_SSL === "false" || (local && process.env.DATABASE_SSL !== "true") ? false : { rejectUnauthorized: false };
  const pool = new Pool({
    connectionString: url.toString(), ssl,
    max: Number(process.env.DATABASE_POOL_MAX) || 5,
    idleTimeoutMillis: 30000, connectionTimeoutMillis: 15000, keepAlive: true,
  });
  // a dropped idle connection (Render and Supabase both close quiet ones) must not crash the app; the pool reconnects
  pool.on("error", e => console.error("[db] connection dropped, will reconnect:", e.message));
  const toPg = sql => { let i = 0; return sql.replace(/\?/g, () => "$" + ++i); };
  const api = client => ({
    get: async (sql, p = []) => (await client.query(toPg(sql), p)).rows[0],
    all: async (sql, p = []) => (await client.query(toPg(sql), p)).rows,
    run: async (sql, p = []) => ({ changes: (await client.query(toPg(sql), p)).rowCount }),
  });
  db = {
    kind: "postgres",
    where: `${url.hostname}${url.port ? ":" + url.port : ""}`,
    ...api(pool),
    async tx(fn) {
      const c = await pool.connect();
      try { await c.query("BEGIN"); const r = await fn(api(c)); await c.query("COMMIT"); return r; }
      catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; }
      finally { c.release(); }
    },
    async init() {
      await pool.query(SCHEMA.replace(/\{REAL\}/g, "DOUBLE PRECISION"));
      for (const [t, c, type] of LATER_COLUMNS) await pool.query(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS ${c} ${type}`);
      // Supabase publishes tables in "public" through its REST API. CallDesk never uses that API, so lock it:
      // with row-level security on and no policies, the API can read nothing, while CallDesk's own
      // connection (the table owner) is unaffected.
      for (const t of TABLES) await pool.query(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`);
    },
    close: () => pool.end(),
  };
} else {
  /* ---------------- SQLite (local file) ---------------- */
  const Database = require("better-sqlite3");
  const DB_PATH = process.env.DB_PATH || path.join(__dirname, "..", "data", "calldesk.db");
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  const s = new Database(DB_PATH);
  s.pragma("journal_mode = WAL");
  s.pragma("foreign_keys = ON");
  const cache = new Map();
  const st = sql => { let p = cache.get(sql); if (!p) { p = s.prepare(sql); cache.set(sql, p); } return p; };
  const api = {
    get: async (sql, p = []) => st(sql).get(...p),
    all: async (sql, p = []) => st(sql).all(...p),
    run: async (sql, p = []) => ({ changes: st(sql).run(...p).changes }),
  };
  db = {
    kind: "sqlite",
    where: DB_PATH,
    path: DB_PATH,
    ...api,
    // SQLite calls are synchronous underneath, so nothing else can run in the middle of a transaction
    // as long as the callback only awaits database calls (which is all CallDesk does in one).
    async tx(fn) {
      s.exec("BEGIN");
      try { const r = await fn(api); s.exec("COMMIT"); return r; }
      catch (e) { if (s.inTransaction) s.exec("ROLLBACK"); throw e; }
    },
    async init() {
      s.exec(SCHEMA.replace(/\{REAL\}/g, "REAL"));
      for (const [t, c, type] of LATER_COLUMNS) {
        if (!s.prepare(`PRAGMA table_info(${t})`).all().some(x => x.name === c)) s.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${type}`);
      }
    },
    close: async () => s.close(),
  };
}

// insert many rows in batches (one round trip per batch, which matters on a remote database)
db.insertMany = async function (table, cols, rows, t = db) {
  const per = Math.max(1, Math.floor(9000 / cols.length));   // well under both engines' parameter limits
  for (let i = 0; i < rows.length; i += per) {
    const chunk = rows.slice(i, i + per);
    const ph = chunk.map(() => "(" + cols.map(() => "?").join(",") + ")").join(",");
    await t.run(`INSERT INTO ${table} (${cols.join(",")}) VALUES ${ph}`, chunk.flat());
  }
};
db.TABLES = TABLES;

module.exports = db;

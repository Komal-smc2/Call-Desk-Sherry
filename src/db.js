// PostgreSQL (Supabase) database layer.
// Queries are written with ? placeholders; they are converted to $1, $2 ... here.
const { Pool } = require("pg");

const URL = process.env.DATABASE_URL;
if (!URL) {
  console.error("DATABASE_URL is not set. Add your Supabase connection string as DATABASE_URL (see SUPABASE.md / the setup steps).");
  process.exit(1);
}

const pool = new Pool({
  connectionString: URL,
  // Supabase requires SSL. Set DATABASE_SSL=false only for a local Postgres.
  ssl: process.env.DATABASE_SSL === "false" ? false : { rejectUnauthorized: false },
  max: Number(process.env.DB_POOL_MAX) || 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 15000,
});
pool.on("error", e => console.error("Database pool error:", e.message));

const toPg = sql => { let n = 0; return sql.replace(/\?/g, () => "$" + ++n); };

const wrap = runner => ({
  all: async (sql, params = []) => (await runner.query(toPg(sql), params)).rows,
  get: async (sql, params = []) => (await runner.query(toPg(sql), params)).rows[0],
  run: async (sql, params = []) => (await runner.query(toPg(sql), params)).rowCount,
});

const db = wrap(pool);

// run several statements atomically: await db.tx(async t => { await t.run(...); ... })
db.tx = async fn => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const out = await fn(wrap(client));
    await client.query("COMMIT");
    return out;
  } catch (e) {
    try { await client.query("ROLLBACK"); } catch (_) {}
    throw e;
  } finally {
    client.release();
  }
};

db.init = () => pool.query(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  pass_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('manager','intern')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  last_active TEXT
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
  "count" INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS contacts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  "row" INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  extra TEXT NOT NULL DEFAULT '{}',
  attempts INTEGER NOT NULL DEFAULT 0,
  interest TEXT NOT NULL DEFAULT '',
  next TEXT NOT NULL DEFAULT '',
  follow_up TEXT NOT NULL DEFAULT '',
  value DOUBLE PRECISION NOT NULL DEFAULT 0,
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
  v DOUBLE PRECISION NOT NULL DEFAULT 0,
  obj TEXT NOT NULL DEFAULT '',
  n TEXT NOT NULL DEFAULT '',
  f TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users (lower(email));
CREATE INDEX IF NOT EXISTS idx_contacts_user ON contacts(user_id);
CREATE INDEX IF NOT EXISTS idx_contacts_file ON contacts(file_id);
CREATE INDEX IF NOT EXISTS idx_calls_contact ON calls(contact_id);
CREATE INDEX IF NOT EXISTS idx_calls_user ON calls(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
`);

db.close = () => pool.end();

module.exports = db;

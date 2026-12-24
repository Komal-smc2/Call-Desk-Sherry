#!/usr/bin/env node
/*
 * Load a CallDesk backup (the .json file from Settings → Backup) into a database.
 *
 *   npm run restore -- calldesk-backup-2026-12-11.json
 *
 * It writes to whatever database this folder is set up for: Supabase if DATABASE_URL is set
 * (in .env or the environment), otherwise the local file. Use it to:
 *   - restore after a mistake or a lost database
 *   - move from the local file (or an older SQLite deployment) to Supabase
 *
 * For safety it refuses to write into a database that already has contacts or more than one user,
 * unless you add --force (which deletes everything in that database first).
 *
 * Older .db backups (from CallDesk versions before Supabase support) can be loaded too:
 *   npm run restore -- calldesk-backup-2026-12-01.db
 */
require("../src/env");
const fs = require("fs");
const db = require("../src/db");

const ORDER = ["users", "settings", "files", "contacts", "calls", "rc_calls"];   // parents before children

function readBackup(file) {
  const raw = fs.readFileSync(file);
  if (raw.slice(0, 15).toString() === "SQLite format 3") {
    const Database = require("better-sqlite3");
    const s = new Database(file, { readonly: true });
    const has = t => !!s.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(t);
    const out = { tables: {} };
    for (const t of ORDER) out.tables[t] = has(t) ? s.prepare(`SELECT * FROM ${t}`).all() : [];
    s.close();
    return out;
  }
  const j = JSON.parse(raw.toString("utf8"));
  if (j.app !== "CallDesk" || !j.tables) throw new Error("That file isn't a CallDesk backup.");
  return j;
}

(async () => {
  const args = process.argv.slice(2);
  const force = args.includes("--force");
  const file = args.find(a => !a.startsWith("--"));
  if (!file) { console.log("Usage: npm run restore -- <backup .json or .db file> [--force]"); process.exit(1); }
  const backup = readBackup(file);
  await db.init();
  console.log(`Restoring ${file} into ${db.kind === "postgres" ? "PostgreSQL at " + db.where : "local file " + db.where}`);

  const users = (await db.get("SELECT COUNT(*) AS n FROM users")).n, contacts = (await db.get("SELECT COUNT(*) AS n FROM contacts")).n;
  if ((users > 1 || contacts > 0) && !force) {
    console.error(`This database already has ${users} users and ${contacts} contacts. Restoring would mix two datasets.\nRun again with --force to delete everything in it first.`);
    process.exit(1);
  }

  const counts = {};
  await db.tx(async t => {
    // empty it (children first). A freshly started CallDesk may hold just the admin from ADMIN_USERNAME.
    for (const tbl of [...ORDER].reverse().concat("sessions")) await t.run(`DELETE FROM ${tbl}`);
    for (const tbl of ORDER) {
      const rows = backup.tables[tbl] || [];
      if (!rows.length) { counts[tbl] = 0; continue; }
      // only copy columns this version knows about
      const known = (await t.all(db.kind === "postgres"
        ? "SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ?"
        : `SELECT name FROM pragma_table_info('${tbl}')`, db.kind === "postgres" ? [tbl] : [])).map(r => r.name);
      const cols = Object.keys(rows[0]).filter(c => known.includes(c));
      await db.insertMany(tbl, cols, rows.map(r => cols.map(c => r[c] ?? null)), t);
      counts[tbl] = rows.length;
    }
  });
  console.log("Restored:", Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", "));
  console.log("Everyone signs in again with their usual username and password.");
  await db.close();
})().catch(async e => { console.error("Restore failed, nothing was changed:", e.message); try { await db.close(); } catch (x) {} process.exit(1); });

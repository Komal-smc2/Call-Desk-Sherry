#!/usr/bin/env node
// Create a user or reset a password from the command line (uses DATABASE_URL if set, otherwise the local file).
//   npm run user -- add "Priya Shah" priya 'S3curePass' admin        (or: salesperson)
//   npm run user -- password priya 'NewPass123'
//   npm run user -- list
require("../src/env");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const db = require("../src/db");

(async () => {
  const [cmd, ...a] = process.argv.slice(2);
  const now = () => new Date().toISOString();
  await db.init();
  if (cmd === "add") {
    const [name, login, password, roleArg = "salesperson"] = a;
    const role = roleArg === "admin" || roleArg === "manager" ? "manager" : "intern";
    if (!name || !login || !password || password.length < 8) { console.error('Usage: npm run user -- add "Name" username password [admin|salesperson]  (password 8+ chars)'); process.exitCode = 1; }
    else {
      const r = await db.run("INSERT INTO users (id,name,email,pass_hash,role,created_at) VALUES (?,?,?,?,?,?) ON CONFLICT (email) DO NOTHING",
        [crypto.randomBytes(12).toString("base64url"), name, login.toLowerCase(), bcrypt.hashSync(password, 10), role, now()]);
      if (r.changes) console.log(`Added ${role === "manager" ? "admin" : "salesperson"} ${login.toLowerCase()}`);
      else { console.error("That username is already taken."); process.exitCode = 1; }
    }
  } else if (cmd === "password") {
    const [login, password] = a;
    if (!login || !password || password.length < 8) { console.error("Usage: npm run user -- password username newpassword  (8+ chars)"); process.exitCode = 1; }
    else {
      const u = await db.get("SELECT id FROM users WHERE email = ?", [login.toLowerCase()]);
      if (!u) { console.error("No user with that username."); process.exitCode = 1; }
      else {
        await db.run("UPDATE users SET pass_hash = ?, active = 1 WHERE id = ?", [bcrypt.hashSync(password, 10), u.id]);
        await db.run("DELETE FROM sessions WHERE user_id = ?", [u.id]);
        console.log(`Password reset for ${login.toLowerCase()}`);
      }
    }
  } else if (cmd === "list") {
    console.log(`Database: ${db.kind === "postgres" ? "PostgreSQL at " + db.where : db.where}`);
    for (const u of await db.all("SELECT name, email, role, active FROM users ORDER BY role, name"))
      console.log(`${(u.role === "manager" ? "admin" : "salesperson").padEnd(12)} ${u.active ? "active  " : "off     "} ${u.email}  (${u.name})`);
  } else {
    console.log('Commands:\n  add "Name" username password [admin|salesperson]\n  password username newpassword\n  list');
  }
  await db.close();
})().catch(async e => { console.error(e.message); try { await db.close(); } catch (x) {} process.exit(1); });

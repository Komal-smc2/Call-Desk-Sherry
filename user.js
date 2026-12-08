#!/usr/bin/env node
// Create a user or reset a password from the command line.
// Needs DATABASE_URL (your Supabase connection string) in .env or in the environment.
//   npm run user -- add "Priya Shah" priya 'S3curePass' admin        (or: salesperson)
//   npm run user -- password priya 'NewPass123'
//   npm run user -- list
require("../src/env");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const db = require("../src/db");

const [cmd, ...a] = process.argv.slice(2);
const now = () => new Date().toISOString();

async function main() {
  await db.init();
  if (cmd === "add") {
    const [name, email, password, roleArg = "salesperson"] = a;
    const role = roleArg === "admin" || roleArg === "manager" ? "manager" : "intern";
    if (!name || !email || !password || password.length < 8) { console.error('Usage: npm run user -- add "Name" username password [admin|salesperson]  (password 8+ chars)'); process.exit(1); }
    await db.run("INSERT INTO users (id,name,email,pass_hash,role,created_at) VALUES (?,?,?,?,?,?)",
      [crypto.randomBytes(12).toString("base64url"), name, email.toLowerCase(), bcrypt.hashSync(password, 10), role, now()]);
    console.log(`Added ${role === "manager" ? "admin" : "salesperson"} ${email}`);
  } else if (cmd === "password") {
    const [email, password] = a;
    if (!email || !password || password.length < 8) { console.error("Usage: npm run user -- password username newpassword  (8+ chars)"); process.exit(1); }
    const n = await db.run("UPDATE users SET pass_hash = ?, active = 1 WHERE email = ?", [bcrypt.hashSync(password, 10), email.toLowerCase()]);
    if (!n) { console.error("No user with that username."); process.exit(1); }
    await db.run("DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = ?)", [email.toLowerCase()]);
    console.log(`Password reset for ${email}`);
  } else if (cmd === "list") {
    for (const u of await db.all("SELECT name, email, role, active FROM users ORDER BY role, name"))
      console.log(`${(u.role === "manager" ? "admin" : "salesperson").padEnd(12)} ${u.active ? "active  " : "off     "} ${u.email}  (${u.name})`);
  } else {
    console.log('Commands:\n  add "Name" username password [admin|salesperson]\n  password username newpassword\n  list');
  }
  await db.close();
}
main().catch(e => { console.error(e.message); process.exit(1); });

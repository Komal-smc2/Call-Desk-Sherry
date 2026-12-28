# Deploying CallDesk on Render + Supabase

This guide puts CallDesk online at a `https://….onrender.com` address (or your own domain) in about 20 minutes:

```
 Salespeople & admins ──► Render (runs CallDesk) ──► Supabase (PostgreSQL: users, contacts, calls, transcripts)
                                  │
                                  └──► RingCentral · Groq · Cloudflare   (optional: recordings, transcripts, AI summaries)
```

- **Render** runs the app. It keeps no data itself, so there's no disk to manage.
- **Supabase** holds all the data in a PostgreSQL database that survives every deploy and restart.

**Tip:** try CallDesk on your computer first ([README → Run it on your computer](README.md#run-it-on-your-computer)). It takes 5 minutes, and you can even point it at your Supabase database to check the connection before deploying.

## Updating your live CallDesk to this version

**What's new:** every contact shows its last call date and time; calls made earlier can be logged with **When was this call? → Earlier**; an imported file can carry a "Last called on" column; the CSV shows the last call as a readable date and time (India time).

**Files that changed (8):** `server.js`, `src/db.js`, `public/app.js`, `public/index.html`, `scripts/smoke-test.js`, `README.md`, `DEPLOY.md`, `.env.example`. No new packages, no new required environment variables, nothing to change in Render or Supabase. (Optional: `APP_TIMEZONE`, default `Asia/Kolkata`, sets the time zone for dates in the CSV.)

1. **Back up first:** sign in as admin → **Settings → Download backup**.
2. **Copy the 8 files** into your project at the same paths. Keep the folders: `public/app.js`, `public/index.html`, `scripts/smoke-test.js`, `src/db.js`. On GitHub's website, open each folder (`public`, `scripts`, `src`) and use **Add file → Upload files** there, then upload the top-level files from the repo's main page.
3. **Check on GitHub** that `public/app.js`, `src/db.js` and `scripts/smoke-test.js` show today's commit, not only the top-level files.
4. **Optional test on your computer:** `npm test` should end with `PASSED: 86 passed, 0 failed`.
5. **Commit / push.** Render redeploys by itself (2–4 minutes).
6. **Check the Render logs** show `Database: PostgreSQL at ...` and `CallDesk running on port ... (Render)`. The new column (`contacts.last_called_at`) is added to Supabase automatically; existing data is untouched.
7. **Check in the app:**
   - Contacts list has a **Last call** column.
   - A contact's page shows "Last call: …" or "Not called yet" under the phone number.
   - Logging a call with **Earlier** and a past date and time puts it in the history at that time.
   - Importing a file with a "Last called on" column shows those people as **Called before** with that date.

**If something goes wrong:** Render → **Events** → previous deploy → **Rollback**. The previous version ignores the new column, so nothing in the database needs undoing.

## Costs and limits

| | Free option | What you give up | Recommended |
|---|---|---|---|
| **Supabase** | Free plan: 500 MB database, no card | Projects pause after **1 week with no activity**; **no automatic backups** (download your own, see *Backups*) | Free is fine to start. 500 MB holds hundreds of thousands of calls and transcripts. Pro adds daily backups and no pausing |
| **Render** | Free instance | Sleeps after 15 idle minutes (first visit then takes up to a minute), and **RingCentral isn't checked while asleep** | **Starter** (always on). `render.yaml` uses Starter; change `plan: starter` to `plan: free` if you want |

RingCentral's API, Groq and Cloudflare are free. For current prices see [render.com/pricing](https://render.com/pricing) and [supabase.com/pricing](https://supabase.com/pricing).

## What you'll need

| For | You need |
|---|---|
| CallDesk itself | A GitHub account, a Render account and a Supabase account |
| RingCentral recordings (optional) | A RingCentral admin login, plus the app, JWT and free Groq key from [RINGCENTRAL.md](RINGCENTRAL.md) steps 1–3 |
| Free AI backup (optional) | A free Cloudflare account ([RINGCENTRAL.md](RINGCENTRAL.md) step 3b) |

You can add RingCentral later. Everything else works without it.

### Pre-flight checklist

On your computer, in the `calldesk` folder:

- [ ] `npm install` then **`npm test`** ends with `PASSED: 86 passed, 0 failed`
- [ ] You've chosen a strong admin password, **not** `change-this-password`
- [ ] `git status` doesn't list `.env` or anything in `data/` (the included `.gitignore` handles this)
- [ ] `package-lock.json` is included (Render's `npm ci` needs it)

---

## Step 1: Create the Supabase project

1. Sign in at **[supabase.com/dashboard](https://supabase.com/dashboard)** and click **New project**.
2. Fill in:
   - **Name:** `calldesk`
   - **Database password:** click **Generate a password**, or make one with **letters and numbers only**. Symbols like `@ # / ? %` break connection strings. **Save it in your password manager**: you need it in step 2, and Supabase won't show it again.
   - **Region:** **Southeast Asia (Singapore)**, the same region as the Render service in step 4. Keeping them together makes every page faster.
3. Click **Create new project** and wait a minute or two until it's ready.

You don't need to create any tables. CallDesk creates them itself the first time it starts.

## Step 2: Copy the connection string (`DATABASE_URL`)

1. In your Supabase project, click **Connect** (top of the page).
2. Choose the **Session pooler** connection string. It looks like:

```
postgresql://postgres.abcdefghijklmnop:[YOUR-PASSWORD]@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres
```

3. Replace `[YOUR-PASSWORD]` (including the brackets) with your database password from step 1.

**Why "Session pooler":** Supabase's *Direct connection* (`db.xxxx.supabase.co`) only works over IPv6, which Render can't use. The Session pooler works over IPv4 and suits an always-running app like CallDesk. Check you copied the one whose host ends in **`pooler.supabase.com`** and whose username is **`postgres.<project-ref>`**.

This string is a password. It goes only into Render's Environment (and your local `.env` if you test locally), never into GitHub.

**Optional: test it from your computer now.** Put the string in `.env` as `DATABASE_URL=...`, run `npm start`, and you should see:

```
Database: PostgreSQL at aws-0-ap-southeast-1.pooler.supabase.com:5432
Created admin "meera" from ADMIN_USERNAME / ADMIN_PASSWORD
CallDesk running on port 3000
```

In Supabase's **Table Editor** you'll now see CallDesk's 7 tables (users, sessions, files, contacts, calls, settings, rc_calls). Remove `DATABASE_URL` from `.env` again if you want local testing to stay separate from production.

---

## Step 3: Put the code on GitHub

1. Create a new **private** repository on GitHub, for example `calldesk`. Leave it empty (no README).
2. In the unzipped `calldesk` folder, run:

```bash
git init
git add .
git commit -m "CallDesk"
git branch -M main
git remote add origin https://github.com/YOUR-ACCOUNT/calldesk.git
git push -u origin main
```

The included `.gitignore` keeps `node_modules`, `data` and `.env` out of the repository, so your passwords, keys, connection string and local test data are never pushed.

> No Git on your computer? Install it from [git-scm.com](https://git-scm.com), or use **GitHub Desktop**: *File → Add local repository* → choose the folder → *Publish repository* (keep **Private** ticked).

---

## Step 4 (recommended): Deploy on Render with the Blueprint

The repository contains `render.yaml`, which describes the whole service: build and start commands, health check, region and every setting.

1. Sign in at [dashboard.render.com](https://dashboard.render.com).
2. Click **New → Blueprint**.
3. Connect your GitHub account if asked, and pick the `calldesk` repository.
4. Render shows a **calldesk** web service and asks for these values:

| Key | What to enter |
|---|---|
| `DATABASE_URL` | The Session pooler string from step 2, with your password in it |
| `ADMIN_USERNAME` | The first admin's username, e.g. `meera` or your email |
| `ADMIN_PASSWORD` | A strong password, 8+ characters |
| `ADMIN_NAME` | The name shown in the app, e.g. `Meera Shah` |
| `RC_CLIENT_ID`, `RC_CLIENT_SECRET`, `RC_JWT` | From [RINGCENTRAL.md](RINGCENTRAL.md) steps 1–2, **or leave empty** to add later |
| `GROQ_API_KEY` | From RINGCENTRAL.md step 3, or leave empty |
| `CF_ACCOUNT_ID`, `CF_API_TOKEN` | From RINGCENTRAL.md step 3b (free backup), or leave empty |

5. Click **Apply** (or **Deploy Blueprint**).

The first build takes 2 to 4 minutes. When the service shows **Live**, open its `https://calldesk-xxxx.onrender.com` link and sign in with the admin username and password. Then go to **Users** to add your salespeople and other admins.

The Blueprint uses the `singapore` region to sit next to a Singapore Supabase project. If your Supabase project is elsewhere, change `region:` in `render.yaml` to the nearest Render region before creating the Blueprint. A region can't be changed after the service exists.

## Step 4 (alternative): Create the Render service by hand

1. **New → Web Service**, then pick the repository.
2. Fill in:

| Field | Value |
|---|---|
| Runtime / Language | Node |
| Branch | `main` |
| Region | Singapore (same as Supabase) |
| Build Command | `npm ci` |
| Start Command | `npm start` |
| Instance Type | Starter (or Free, with the limits above) |

3. Open **Advanced**:
   - **Health Check Path:** `/healthz`
   - **No disk is needed.**
   - **Environment Variables:**

| Key | Value |
|---|---|
| `NODE_VERSION` | `20` |
| `COOKIE_SECURE` | `true` |
| `DATABASE_URL` | Session pooler string from step 2 |
| `ADMIN_USERNAME` | your admin username |
| `ADMIN_PASSWORD` | a strong password, 8+ characters |
| `ADMIN_NAME` | your name |
| `RC_CLIENT_ID`, `RC_CLIENT_SECRET`, `RC_JWT`, `GROQ_API_KEY` | optional, see Step 7 |
| `CF_ACCOUNT_ID`, `CF_API_TOKEN` | optional, see Step 7 |

4. Click **Create Web Service**.

---

## Step 5: Check it worked

In the Render service's **Logs** you should see:

```
Database: PostgreSQL at aws-0-ap-southeast-1.pooler.supabase.com:5432
Created admin "meera" from ADMIN_USERNAME / ADMIN_PASSWORD
CallDesk running on port 10000 (Render)
```

Then:
1. Open the site, sign in, and add one salesperson.
2. In Render, run **Manual Deploy → Deploy latest commit**. After the deploy, sign in again: the salesperson is still there. That confirms the data lives in Supabase.
3. In Supabase's **Table Editor**, the CallDesk tables show **RLS enabled**. CallDesk switches this on so Supabase's public data API can't read anything. That's expected; you don't need to add any policies.

If the logs say `DATABASE_URL is not set` and `Exited with status 1`, the app stopped on purpose so it never saves data to a temporary file that Render deletes. Add `DATABASE_URL` under **Environment** (exact name, no spaces, value not empty), then **Save, rebuild and deploy**.

---

## Step 6: Your own domain (optional)

1. In the Render service, open **Settings → Custom Domains → Add Custom Domain**, e.g. `calls.yourcompany.com`.
2. At your domain provider, add the DNS record Render shows (for a subdomain, a **CNAME** to `calldesk-xxxx.onrender.com`).
3. Render issues the HTTPS certificate automatically once DNS is in place.

---

## Step 7: RingCentral recordings + AI summaries (optional)

1. Follow **[RINGCENTRAL.md](RINGCENTRAL.md)** steps 1–3 (and 3b for the free backup) to get your keys.
2. In the Render service, open **Environment** and fill in:

| Key | Required for |
|---|---|
| `RC_CLIENT_ID`, `RC_CLIENT_SECRET`, `RC_JWT` | Finding the recordings in RingCentral |
| `GROQ_API_KEY` | Transcripts and summaries (main, free) |
| `CF_ACCOUNT_ID`, `CF_API_TOKEN` | Backup when Groq is at its free limit or down (free) |

3. **Save**. Render redeploys. In **Logs** you should see a line like:

```
[ringcentral] on: checking RingCentral every 5 min, AI: Groq then Cloudflare
```

4. In CallDesk, open **Users** and check each salesperson's **RingCentral extension**. It's filled in automatically when their CallDesk username is their RingCentral email; otherwise pick it.
5. Open **Settings → RingCentral recordings** and click **Check now**. Recordings appear on contacts' pages 5 to 10 minutes after each call.

Transcripts and summaries are stored in Supabase (a few KB per call). Recordings themselves play straight from RingCentral, so no storage is needed for audio. Keep `RC_STORE_AUDIO` off on Render, since there's no disk to keep copies on.

---

## Moving existing data into Supabase

If you already used CallDesk (on your computer, or an earlier Render deployment with a disk), you can bring everything across:

1. In the **old** CallDesk, sign in as admin → **Settings → Backup → Download backup**. Older versions give a `.db` file, this version a `.json` file. Both work.
2. On your computer, in the **new** `calldesk` folder, put your Supabase `DATABASE_URL` in `.env`.
3. Run:

```bash
npm install
npm run restore -- path/to/calldesk-backup-2026-12-11.json
```

It refuses to write into a database that already has data. If Supabase only has the fresh admin from `ADMIN_USERNAME`, that's fine. To replace existing data on purpose, add `--force`. Everyone then signs in with their usual username and password.

---

## Day-to-day

### Updating the app (including to a newer CallDesk zip)
1. Copy the new files over your repository folder, but keep your `.gitignore`. Never copy a `data` folder or `.env` into the repository.
2. `npm install`, then `npm test`, then commit and push:

```bash
git add .
git commit -m "Update CallDesk"
git push
```

Render rebuilds and redeploys automatically. Your data in Supabase is untouched, and database changes for new features are applied automatically when the new version starts. Because there's no disk, Render can switch over with **no downtime**.

If the update adds new settings (check `.env.example` and the table below), add them under **Environment**. An existing service doesn't pick them up from `render.yaml` by itself.

### Backups
- **Supabase's free plan has no automatic backups.** Download your own regularly: sign in as admin → **Settings → Backup → Download backup** (one `.json` file with users, contacts, calls and transcripts; sign-in sessions are left out). Weekly, and before big changes, is a good habit. Keep copies off Supabase, e.g. Google Drive.
- To restore one: see *Moving existing data into Supabase* above (`npm run restore -- file.json --force`).
- **Supabase Pro** adds automatic daily backups you can restore from the Supabase dashboard.

### Keeping the free Supabase project awake
Free Supabase projects pause after a week with no activity. A team using CallDesk on working days keeps it active, and so does RingCentral checking every 5 minutes on an always-on Render service. If it does pause (e.g. over a long holiday), Render's logs show database errors and the site says it can't reach the database. Open the project in the Supabase dashboard and click **Restore project**. Your data is kept.

### Forgotten admin password
- In Render **Environment**, set a new `ADMIN_PASSWORD` and add `ADMIN_RESET_PASSWORD` = `true`, then save (Render redeploys). Sign in with the new password, then delete `ADMIN_RESET_PASSWORD` or set it to `false`.
- Or, on your computer with `DATABASE_URL` in `.env`: `npm run user -- password meera 'NewPassword123'`. Other commands: `npm run user -- list`, and `npm run user -- add "Name" username 'Password123' admin`.

Changing `ADMIN_USERNAME` later creates an additional admin with that username. It doesn't rename the existing one.

### Changing settings
Render → **Environment**. Saving triggers a redeploy.

| Variable | Default | Notes |
|---|---|---|
| `DATABASE_URL` | none | Supabase **Session pooler** string. Required on Render |
| `DATABASE_POOL_MAX` | `5` | Database connections CallDesk keeps open. Plenty for a sales team |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` / `ADMIN_NAME` | none | First admin, created once at startup |
| `ADMIN_RESET_PASSWORD` | `false` | `true` for one deploy to force `ADMIN_PASSWORD` onto that admin |
| `COOKIE_SECURE` | `true` on Render | Sign-in cookie only over HTTPS. Keep it on |
| `SESSION_DAYS` | `30` | How long people stay signed in |
| `NODE_VERSION` | `20` | Node.js version Render uses |
| `RC_CLIENT_ID` / `RC_CLIENT_SECRET` / `RC_JWT` | none | RingCentral connection. Empty = feature off |
| `RC_POLL_MINUTES` | `5` | How often to check RingCentral |
| `RC_MIN_SECONDS` | `20` | Shorter calls aren't transcribed |
| `GROQ_API_KEY` | none | Main AI (free) |
| `CF_ACCOUNT_ID` / `CF_API_TOKEN` | none | Backup AI (free) |
| `TRANSCRIBE_LANGUAGE` | auto | `hi` or `en` to force a language |

`PORT` and `RENDER` are set by Render automatically. Don't add them. The full list is in `.env.example` and [RINGCENTRAL.md](RINGCENTRAL.md).

---

## Troubleshooting

| What you see in Render's logs or the site | Fix |
|---|---|
| `Can't open the database … ENETUNREACH` or an address with colons like `2406:da18:…` | You used Supabase's **Direct connection**. Use the **Session pooler** string (host ends in `pooler.supabase.com`) |
| `password authentication failed` | Wrong database password in `DATABASE_URL`, or `[YOUR-PASSWORD]` still has its brackets. Reset the password under Supabase **Project Settings → Database** if needed, and update `DATABASE_URL` |
| `Tenant or user not found` | The username in the string must be `postgres.<project-ref>` for the pooler. Copy the Session pooler string again rather than editing a direct one |
| `DATABASE_URL isn't a valid connection string` | Your password has symbols like `@ # / ? %`. Reset it to letters and numbers, or percent-encode them |
| `DATABASE_URL is not set` then `Exited with status 1` | Render → your service → **Environment**: add `DATABASE_URL` (the Supabase Session pooler string). Check the name is exact and the value isn't empty |
| `Cannot find module './src/...'` | A file is missing from GitHub, usually because files were uploaded one by one and lost their folders. Compare GitHub with the zip: `src/` needs `db.js`, `env.js`, `ringcentral.js`; `scripts/` needs `user.js`, `restore.js`, `smoke-test.js`; `public/` needs `app.js`, `index.html` |
| Site says *"Can't reach the database right now"* | The Supabase project is paused or restarting. Open it in the Supabase dashboard (**Restore project** if paused). CallDesk reconnects by itself |
| `remaining connection slots are reserved` / `too many clients` | Another app is using the same Supabase project heavily. Lower `DATABASE_POOL_MAX` (e.g. `3`) |
| `Wrong username or password` for the admin | The admin is created only once. If `ADMIN_PASSWORD` was changed later, use the reset steps above |
| Logs say `No users yet. Set ADMIN_USERNAME and ADMIN_PASSWORD` | Add both variables in **Environment** and save |
| Logs say `ADMIN_PASSWORD is still the example value` | Set a real password, and add `ADMIN_RESET_PASSWORD=true` for one deploy |
| Build fails on `better-sqlite3` or `pg` | Make sure `NODE_VERSION` is `20`, then **Clear build cache & deploy** |
| `npm ci` fails saying the lock file is missing | Commit `package-lock.json` (it's included in the zip) |
| Signed in, then sent straight back to sign-in | You're opening the site over plain `http://`. Use the `https://` address |
| Site takes ~1 minute to open | Render free plan sleeping. Switch to Starter |
| No `[ringcentral] on` line in the logs | One of `RC_CLIENT_ID`, `RC_CLIENT_SECRET`, `RC_JWT` is missing |
| **Settings** shows "RingCentral sign-in failed" or a 403 | See [RINGCENTRAL.md](RINGCENTRAL.md) troubleshooting (production keys, app permissions, JWT) |
| Recordings stay "Transcribing…" | `GROQ_API_KEY` missing or wrong, or both AI services hit their free daily limit; it continues by itself later |

---

## What's in the repository for Render + Supabase

| File | Purpose |
|---|---|
| `render.yaml` | Blueprint: web service, region, health check, all settings (no disk needed) |
| `src/db.js` | Connects to Supabase when `DATABASE_URL` is set (SSL, reconnects after dropped connections), creates and updates the tables, and locks Supabase's public API out of them. Without `DATABASE_URL` it uses a local file, for your computer |
| `server.js` | Reads `PORT` from Render, serves `/healthz` (also checks the database), shuts down cleanly on deploys |
| `scripts/restore.js` | `npm run restore`: loads a backup into Supabase or a local database |
| `scripts/smoke-test.js` | `npm test`: 86 end-to-end checks to run before each deploy |
| `.node-version`, `package-lock.json` | Pin Node.js 20 and exact dependency versions for `npm ci` |

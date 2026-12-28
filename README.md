# CallDesk

A sales call tracker for salespeople and admins.

- **Salespeople** import their Excel/CSV contact list, call down a queue, and log each call in a few taps: how it went, who they spoke to, interest, next step, need, expected value, objection, notes and follow-up date. They can delete a contact from its page. Each imported list has a **campaign name**, and any contact can be starred **High priority**: starred people go to the top of the call queue and the contact list, and have their own filter. Every contact shows its **last call** date and time. A call made earlier (for example before the list was uploaded) can be logged with **When was this call? → Earlier**, and a file can carry a "Last called on" column.
- **Admins** see a team overview and each salesperson's scorecard: calls, pick-up rate, hot leads, meetings, deals, pipeline, overdue follow-ups, a 14-day chart, objections and the full contact sheet. They can export anyone's sheet to CSV (with Campaign and Priority columns), star high-priority contacts on anyone's sheet, manage users, and rename the team label ("Salesperson" by default) to whatever you use, e.g. "Sales executive".
- **RingCentral (optional):** each call's recording, an automatic transcript and a short AI summary appear on the contact's page, using free services. See **[RINGCENTRAL.md](RINGCENTRAL.md)**.

It is one small Node.js app. In production it runs on **Render** and keeps its data in **Supabase** (PostgreSQL). On your own computer it can simply use a local database file, so there's nothing extra to install for trying it out.

| I want to… | Read |
|---|---|
| Try it on my own computer | [Run it on your computer](#run-it-on-your-computer) (below) |
| Put it online (Render + Supabase) | **[DEPLOY.md](DEPLOY.md)** |
| Run it on my own Linux server | [Run it on your own server](#run-it-on-your-own-server) |
| Add RingCentral recordings + AI summaries | **[RINGCENTRAL.md](RINGCENTRAL.md)** |

---

## Run it on your computer

This takes about 5 minutes on Windows, Mac or Linux. Your data stays on your computer, in a `data` folder next to the app.

### 1. Install Node.js (once)

Download the **LTS** version (20 or newer) from **[nodejs.org](https://nodejs.org)** and install it with the default options. Then open a terminal and check:

```bash
node -v     # should print v20.x or newer
npm -v
```

> **Opening a terminal:** on Windows, press Start, type **PowerShell**, and open it. On Mac, open **Terminal** from Applications → Utilities.

### 2. Unzip CallDesk and open a terminal in its folder

Unzip `CallDesk.zip`. You get a `calldesk` folder. Then move into it, using your own path:

```bash
cd Downloads/calldesk                 # Mac / Linux
cd $HOME\Downloads\calldesk           # Windows PowerShell
```

On Windows you can also open the folder in File Explorer, click the address bar, type `powershell` and press Enter.

### 3. Create your settings file

```bash
cp .env.example .env                  # Mac / Linux
copy .env.example .env                # Windows
```

Open `.env` in any text editor (Notepad, TextEdit, VS Code) and set your admin login:

```ini
ADMIN_USERNAME=meera
ADMIN_PASSWORD=Choose-a-strong-password
ADMIN_NAME=Meera Shah
```

Leave everything else as it is for now. With `DATABASE_URL` empty, CallDesk keeps its data in a local file (`data/calldesk.db`), which is ideal for trying it out. The RingCentral and AI lines can stay empty too.

> On Windows, files starting with a dot may be hidden. In File Explorer use **View → Show → Hidden items**, or run `notepad .env` in the terminal.

### 4. Install and start

```bash
npm install          # first time only, about a minute
npm start
```

You should see:

```
Database: local file …/calldesk/data/calldesk.db
Created admin "meera" from ADMIN_USERNAME / ADMIN_PASSWORD
CallDesk running on port 3000
```

### 5. Open it

Go to **http://localhost:3000** in your browser and sign in with the username and password from `.env`.

To try the whole flow:
1. **Users → Add salesperson**: create one for yourself to test, e.g. username `riya`.
2. **Log out**, and sign in as that salesperson.
3. **Import** an Excel or CSV contact list, then **Start calling** and log a few calls.
4. Log out, sign back in as admin, and look at **Overview** and **Salespeople**.

### Everyday commands

| To… | Do this |
|---|---|
| Stop the app | Press **Ctrl + C** in the terminal |
| Start it again | `npm start` (your data is kept) |
| Restart automatically when you edit code | `npm run dev` |
| Use a different port | Set `PORT=4000` in `.env`, then open http://localhost:4000 |
| List users / reset a password | `npm run user -- list` · `npm run user -- password meera 'NewPass123'` |
| Start completely fresh (deletes all data) | Stop the app, delete the `data` folder, `npm start` |
| Check everything works (about 10 seconds) | `npm test`. It runs 86 checks on a throwaway copy and never touches your data, not even Supabase if `DATABASE_URL` is set |

With `DATABASE_URL` empty, all your data is in the `data` folder (`data/calldesk.db`).

### Use your Supabase database from your computer (optional)

Put your Supabase **Session pooler** connection string in `.env` as `DATABASE_URL=...` (how to get it: [DEPLOY.md step 2](DEPLOY.md#step-2-copy-the-connection-string-database_url)) and run `npm start`. The first line then says `Database: PostgreSQL at …pooler.supabase.com:5432`. This is useful to check the connection before deploying, to run `npm run user` or `npm run restore` against production, or to share one database between your computer and Render. Remember it's then **live data**.

### Open it from your phone (same Wi-Fi)

Find your computer's local IP address (`ipconfig` on Windows, the line *IPv4 Address*; on Mac, **System Settings → Wi-Fi → Details**), then open `http://THAT-IP:3000` on your phone, e.g. `http://192.168.1.20:3000`. If it doesn't load, allow Node.js through your computer's firewall when asked. Tapping a phone number only places a call on a phone.

### Try RingCentral recordings locally

This works on your computer too. CallDesk *checks* RingCentral every few minutes rather than waiting to be called, so no public web address is needed. Add `RC_CLIENT_ID`, `RC_CLIENT_SECRET`, `RC_JWT`, `GROQ_API_KEY` (and optionally `CF_ACCOUNT_ID` + `CF_API_TOKEN`) to `.env` as described in **[RINGCENTRAL.md](RINGCENTRAL.md)**, restart with `npm start`, and watch the terminal for lines starting with `[ringcentral]`.

### If something goes wrong

| What you see | Fix |
|---|---|
| `'node' is not recognized` / `command not found: npm` | Node.js isn't installed, or the terminal was open before you installed it. Close the terminal, open a new one, and try again |
| `npm install` fails on **better-sqlite3** | Usually an old or very new Node version. Install the current **LTS** from nodejs.org, delete the `node_modules` folder and run `npm install` again. On Windows, if it still fails, rerun the Node installer and tick *"Automatically install the necessary tools"* |
| `EADDRINUSE: address already in use :::3000` | Something else is using port 3000 (maybe CallDesk is already running in another window). Close it, or set `PORT=4000` in `.env` |
| `No users yet. Set ADMIN_USERNAME and ADMIN_PASSWORD` | `.env` is missing or still named `.env.example`, or those two lines are empty |
| `Wrong username or password` for the admin | The admin is created only once. If you changed `ADMIN_PASSWORD` afterwards, run `npm run user -- password meera 'NewPass123'` |
| `Can't open the database (postgres …)` | Only when `DATABASE_URL` is set: check it's Supabase's **Session pooler** string with your password filled in. See DEPLOY.md *Troubleshooting* |
| Sign-in works but you're sent straight back to the sign-in page | `COOKIE_SECURE=true` only works over https. Keep it `false` on your computer |
| `WARNING: ADMIN_PASSWORD is still the example value` | Change it in `.env`, then run `npm run user -- password admin 'NewPass123'` |

---

## Put it online

- **Render + Supabase (recommended):** follow **[DEPLOY.md](DEPLOY.md)**. Create a free Supabase project, copy its connection string, and the included `render.yaml` sets up Render once the code is on GitHub.
- **Your own server:** see below. Use Supabase (or any PostgreSQL) via `DATABASE_URL`, or leave it empty to keep a local database file on the server.

## Run it on your own server

The same steps as on your computer (Node.js 18+, `npm install`, `.env`, `npm start`), then keep it running and put HTTPS in front. Set `DATABASE_URL` to use Supabase or another PostgreSQL. Without it, data is kept in `data/calldesk.db` on the server, so back that folder up.

### With Node.js and PM2

```bash
cd calldesk
cp .env.example .env      # set ADMIN_USERNAME and ADMIN_PASSWORD
npm install --omit=dev
npm install -g pm2
pm2 start server.js --name calldesk
pm2 save
pm2 startup               # follow the printed command so it starts on boot
```

### With Docker

```bash
cd calldesk
cp .env.example .env      # set ADMIN_USERNAME and ADMIN_PASSWORD first
docker compose up -d --build
```

With `DATABASE_URL` set in `.env`, data goes to that PostgreSQL/Supabase database. Otherwise it's stored in `./data` on the host, which survives restarts and rebuilds.

### HTTPS with Nginx or Caddy

Run CallDesk on port 3000 and put Nginx (or Caddy) in front of it.

**Nginx** (`/etc/nginx/sites-available/calldesk`):

```nginx
server {
    server_name calls.yourcompany.com;
    client_max_body_size 30m;            # large contact files

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

```bash
sudo ln -s /etc/nginx/sites-available/calldesk /etc/nginx/sites-enabled/
sudo certbot --nginx -d calls.yourcompany.com
sudo systemctl reload nginx
```

**Caddy** gets the certificate automatically:

```
calls.yourcompany.com {
    reverse_proxy 127.0.0.1:3000
}
```

Once HTTPS works, set `COOKIE_SECURE=true` in `.env` and restart.

---

## Settings (`.env`)

**Basics**

| Setting | Default | What it does |
|---|---|---|
| `ADMIN_USERNAME` | (none) | Username of the first admin, created at startup if it doesn't exist yet |
| `ADMIN_PASSWORD` | (none) | That admin's password (8+ characters). Restarts won't overwrite it if it's changed in the app |
| `ADMIN_NAME` | `Admin` | Display name for that admin |
| `ADMIN_RESET_PASSWORD` | `false` | `true` for one restart forces `ADMIN_PASSWORD` onto that admin (forgotten password); set back to `false` after |
| `DATABASE_URL` | (empty) | PostgreSQL connection string. For Supabase use the **Session pooler** string. Empty = local file |
| `DB_PATH` | `./data/calldesk.db` | Local database file, used only when `DATABASE_URL` is empty |
| `DATABASE_POOL_MAX` | `5` | Database connections kept open (PostgreSQL only) |
| `DATABASE_SSL` | on (off for localhost) | `false` only for a PostgreSQL without SSL on your own network |
| `PORT` | `3000` | Port the app listens on (Render sets this itself) |
| `COOKIE_SECURE` | `false` (`true` on Render) | Sign-in cookie only over https. Keep `false` on your computer |
| `SESSION_DAYS` | `30` | How long people stay signed in |
| `APP_TIMEZONE` | `Asia/Kolkata` | Time zone for the "Last call" date and time in the CSV download. The app screens always use each person's own device time |

**RingCentral + AI** (all optional; details in [RINGCENTRAL.md](RINGCENTRAL.md))

| Setting | Default | What it does |
|---|---|---|
| `RC_CLIENT_ID`, `RC_CLIENT_SECRET`, `RC_JWT` | (none) | Connect your RingCentral account. Leave empty to switch the feature off |
| `RC_POLL_MINUTES` | `5` | How often to check for new recordings |
| `RC_MIN_SECONDS` | `20` | Shorter calls aren't transcribed |
| `RC_LOOKBACK_HOURS` | `24` | How far back the first check looks |
| `RC_STORE_AUDIO` | `false` | `true` keeps a copy of each recording in `data/recordings` (needs a real disk; keep `false` on Render) |
| `GROQ_API_KEY` | (none) | Main AI: transcripts (Whisper) and summaries (Llama), free |
| `CF_ACCOUNT_ID`, `CF_API_TOKEN` | (none) | Backup AI: Cloudflare Workers AI, free |
| `TRANSCRIBE_LANGUAGE` | auto | `hi` or `en` to force a language |
| `TRANSCRIBE_MODEL`, `SUMMARY_MODEL` | `whisper-large-v3`, `llama-3.3-70b-versatile` | Main models |
| `AI_BASE_URL`, `AI_API_KEY` | Groq | Use another OpenAI-compatible service as the main AI |

## Accounts

There is no sign-up page and no demo account. Nobody can get in until you create the first admin in `.env`.

- **First admin:** set `ADMIN_USERNAME` and `ADMIN_PASSWORD` in `.env` and start the app. It creates that admin once; later restarts leave it alone.
- **Everyone else:** admins open **Users** and click **Add salesperson** or **Add admin**, then enter a name, a username (an email address works too) and a starting password to share with them.
- **Admins** see the overview, every salesperson's scorecard and contacts, the Users page and Settings. **Salespeople** see only their own contacts and results.
- From **Users**, admins can edit names, reset passwords, **switch off** an account (blocks sign-in, keeps the data) or **remove** it (deletes the user and all their data). There is always at least one active admin. With RingCentral connected, this page also links each person to their RingCentral extension.
- Everyone can change their own name and password from their name in the sidebar (on phones, the **Account** button).
- **Settings** sets what the app calls salespeople (e.g. "Sales executive"), the daily call target, RingCentral status and backups.

Locked out? Either use `ADMIN_RESET_PASSWORD=true` for one restart, or the command line:

```bash
npm run user -- list
npm run user -- password admin 'NewPassword123'
npm run user -- add "Meera Shah" meera 'Password123' admin        # or: salesperson
```

These work on whichever database `.env` points to: the local file, or Supabase when `DATABASE_URL` is set. With Docker, put `docker compose exec calldesk` in front, e.g. `docker compose exec calldesk npm run user -- list`.

## Backups

Admins can download a copy any time from **Settings → Backup**: one `.json` file with users, contacts, calls, transcripts and settings (sign-in sessions are left out). It works the same on Supabase and on a local file.

**On Supabase's free plan there are no automatic backups**, so download one regularly (weekly, and before big changes) and keep it somewhere safe.

To load a backup into an **empty** database (a new Supabase project, or a fresh local file):

```bash
npm run restore -- calldesk-backup-2026-12-11.json
```

It writes to whatever `.env` points to (`DATABASE_URL`, or the local file). It refuses to overwrite a database that already has data unless you add `--force`, which deletes everything in that database first. The same command moves data from the local file, or from an older `.db` backup, into Supabase.

## Updating

Replace the code files (keep the `data` folder and `.env`), then `npm install`, `npm test`, and restart (`npm start`, `pm2 restart calldesk`, or `docker compose up -d --build`). Database changes are applied automatically at startup, on Supabase and on the local file. On Render, push to GitHub (see DEPLOY.md).

---

## Security

What's built in:

- **Passwords** are stored as bcrypt hashes. Nobody can sign up; only admins create accounts.
- **Sessions** use a random token in an HttpOnly, SameSite=Lax cookie (Secure on https), so they can't be read by scripts or sent from other sites.
- **Repeated wrong passwords** for the same username are blocked for 15 minutes after 10 tries.
- **Permissions** are checked on the server for every request. Salespeople can only read or change their own contacts. Users, team data, settings and backups are admin-only.
- **Browser protection:** a strict Content-Security-Policy, no inline scripts, every piece of user-entered text escaped, plus nosniff, frame and (on https) HSTS headers.
- **CSV exports** neutralise spreadsheet formulas (a name like `=HYPERLINK(...)` is exported as text).
- **Backups** downloaded from Settings leave out sign-in sessions.
- **Supabase:** CallDesk connects over SSL and switches on row-level security for its tables with no policies, so Supabase's public data API (the "anon" key) can read nothing. Only CallDesk's own connection can.
- **RingCentral** credentials are only ever sent to RingCentral's own servers. Recordings are played through CallDesk after a permission check, never by sharing RingCentral links.
- **Secrets** live only in `.env` / Render's Environment. `.gitignore` keeps `.env` and `data/` out of Git.

**Known item, low risk:** `npm audit` reports the Excel reader **SheetJS** (`xlsx` 0.18.5, the last version published on npm) for problems that are triggered by opening a specially crafted spreadsheet. In CallDesk, spreadsheets are only opened in the browser of the person importing their own file, and the server never opens spreadsheets, so the practical risk is small. To clear it, install SheetJS's current version from its official site on a computer with internet access, run the tests, and commit both package files:

```bash
npm install https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz
npm test
git add package.json package-lock.json && git commit -m "Update SheetJS" && git push
```

## Project layout

```
server.js            API and web server (Express), health check at /healthz
src/db.js            Database: Supabase/PostgreSQL via DATABASE_URL, or a local SQLite file; creates and updates tables
src/env.js           Reads .env
src/ringcentral.js   RingCentral sync, transcription and summaries, with AI fallback
scripts/user.js      Command-line account tools (npm run user)
scripts/restore.js   Load a backup into an empty database (npm run restore)
scripts/smoke-test.js  End-to-end checks (npm test)
public/index.html    App page and styles
public/app.js        App logic (screens, call logging, import, charts, recordings)
render.yaml          Render Blueprint (see DEPLOY.md; data lives in Supabase)
Dockerfile, docker-compose.yml   Docker setup
.env.example         All settings, with comments
README.md, DEPLOY.md, RINGCENTRAL.md   Guides
```

Excel files are read in the browser with SheetJS (served from `node_modules/xlsx`), so contact files never have to be stored on the server. Only the rows are sent.

## API summary

In the database, admins have the role value `manager` and salespeople `intern`. The API accepts `admin` / `salesperson` as well. The words shown on screen come from the team label in Settings.

All routes are under `/api` and use a session cookie after sign-in.

| Method | Route | Who | Purpose |
|---|---|---|---|
| POST | `/auth/login`, `/auth/logout`, `/auth/password` | all | Sign in, sign out, change password |
| GET / PATCH | `/me` | all | Current user / change own name |
| GET | `/contacts`, `/files` | salesperson (admin with `?intern=id`) | Contact sheet and imported files |
| POST | `/files` | salesperson | Import `{name, campaign, rows:[{name, company, phone, city, priority, lastCalled, extra}]}` |
| PATCH | `/files/:id` | owner or admin | Rename the campaign `{campaign}` |
| DELETE | `/files/:id` | owner or admin | Remove a file with its contacts and calls |
| POST | `/contacts/:id/calls` | salesperson | Log a call; optional `at` (ISO date-time, not in the future) for a call made earlier |
| PATCH | `/contacts/:id` | owner or admin | Mark or unmark high priority `{priority: true/false}` |
| DELETE | `/contacts/:id` | owner or admin | Delete one person and their calls |
| GET | `/team` | admin | All salespeople with their contacts and files |
| GET/POST/PATCH/DELETE | `/users` | admin | Manage accounts: POST `{name, username, password, role: "admin" or "salesperson"}` |
| GET/PUT | `/settings` | all / admin | Daily call target and team label |
| GET | `/export` | salesperson (admin with `?intern=id`) | CSV download, starting with Campaign and Priority columns |
| GET | `/backup` | admin | Download all data as JSON (no sessions) |
| GET | `/features` | all | Which optional features are on |
| GET | `/rc/calls/:id`, `/rc/calls/:id/audio` | owner or admin | Transcript and summary; recording audio |
| GET | `/rc/unmatched` | salesperson | Own recordings with no matching contact |
| POST | `/rc/calls/:id/assign` | owner or admin | Attach a recording to a contact |
| GET/POST | `/rc/status`, `/rc/sync`, `/rc/retry`, `/rc/extensions` | admin | RingCentral status, check now, retry failed, list extensions |
| PUT | `/users/:id/rc-extension` | admin | Link a user to a RingCentral extension |
| GET | `/healthz` (no `/api`) | anyone | Health check |

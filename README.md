# CallDesk

A sales call tracker for salespeople and admins.

- **Salespeople** import their Excel/CSV contact list, call down a queue, and log each call in a few taps: how it went, who they spoke to, interest, next step, need, expected value, objection, notes and follow-up date. They can delete a contact from its page.
- **Admins** see a team overview and each salesperson's scorecard: calls, pick-up rate, hot leads, meetings, deals, pipeline, overdue follow-ups, a 14-day chart, objections and the full contact sheet. They can export anyone's sheet to CSV, manage users, and rename the team label ("Salesperson" by default) to whatever you use, e.g. "Sales executive".

It is one small Node.js server with a SQLite database file. There's no separate database server to install.

---

## Requirements

- Node.js 18 or newer (20 LTS recommended), **or** Docker
- About 100 MB of disk space

## Deploying on Render

See **[DEPLOY.md](DEPLOY.md)**. The repository includes a `render.yaml` Blueprint (web service, persistent disk, health check), so it's a few clicks once the code is on GitHub.

## Option A: run with Node.js

```bash
cd calldesk
npm install
cp .env.example .env      # then set ADMIN_USERNAME and ADMIN_PASSWORD in .env
npm start
```

Open `http://YOUR-SERVER:3000` and sign in with the `ADMIN_USERNAME` and `ADMIN_PASSWORD` from `.env`. Then add your team from **Users → Add salesperson** (or **Add admin**).

To keep it running after you log out of the server, use a process manager such as PM2:

```bash
npm install -g pm2
pm2 start server.js --name calldesk
pm2 save
pm2 startup               # follow the printed command so it starts on boot
```

## Option B: run with Docker

```bash
cd calldesk
cp .env.example .env      # set ADMIN_USERNAME and ADMIN_PASSWORD first
docker compose up -d --build
```

The database is stored in `./data` on the host, so it survives restarts and rebuilds.

---

## Put it on a domain with HTTPS (recommended)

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

Then enable the site and get a free certificate:

```bash
sudo ln -s /etc/nginx/sites-available/calldesk /etc/nginx/sites-enabled/
sudo certbot --nginx -d calls.yourcompany.com
sudo systemctl reload nginx
```

Once HTTPS works, set `COOKIE_SECURE=true` in `.env` (or in `docker-compose.yml`) and restart the app.

**Caddy** is simpler still. It gets the certificate automatically:

```
calls.yourcompany.com {
    reverse_proxy 127.0.0.1:3000
}
```

---

## Settings (`.env`)

| Setting | Default | What it does |
|---|---|---|
| `ADMIN_USERNAME` | (none) | Username of the first admin, created at startup if it doesn't exist yet |
| `ADMIN_PASSWORD` | (none) | That admin's password (8+ characters). Change it after first sign-in if you like; restarts won't overwrite it |
| `ADMIN_NAME` | `Admin` | Display name for that admin |
| `ADMIN_RESET_PASSWORD` | `false` | Set `true` for one restart to force `ADMIN_PASSWORD` onto that admin (forgotten password), then back to `false` |
| `PORT` | `3000` | Port the app listens on |
| `DB_PATH` | `./data/calldesk.db` | Where the database file lives |
| `COOKIE_SECURE` | `false` | Set `true` when served over HTTPS |
| `SESSION_DAYS` | `30` | How long people stay signed in |

## Accounts

There is no sign-up page and no demo account. Nobody can get in until you create the first admin in `.env`.

- **First admin:** set `ADMIN_USERNAME` and `ADMIN_PASSWORD` in `.env` and start the app. It creates that admin once; later restarts leave it alone.
- **Everyone else:** admins open **Users** and click **Add salesperson** or **Add admin**, then enter a name, a username (an email address works too) and a starting password to share with them.
- **Admins** see the overview, every salesperson's scorecard and contacts, the Users page and Settings. **Salespeople** see only their own contacts and results.
- From **Users**, admins can edit names, reset passwords, **switch off** an account (blocks sign-in, keeps the data) or **remove** it (deletes the user and all their data). There is always at least one active admin.
- Everyone can change their own name and password from their name in the sidebar (on phones, the **Account** button).
- **Settings** sets what the app calls salespeople (e.g. "Sales executive") and the daily call target.

Locked out? Either use `ADMIN_RESET_PASSWORD=true` for one restart, or the command line on the server:

```bash
npm run user -- list
npm run user -- password admin 'NewPassword123'
npm run user -- add "Meera Shah" meera 'Password123' admin        # or: salesperson
```

With Docker, put `docker compose exec calldesk` in front, for example `docker compose exec calldesk npm run user -- list`.

## Backups

All data is in one file, `data/calldesk.db` (plus `-wal`/`-shm` files while running). Admins can download a copy any time from **Settings → Backup**. On the server you can also back it up safely while the app runs:

```bash
sqlite3 data/calldesk.db ".backup 'backup-$(date +%F).db'"
```

Or stop the app and copy the `data` folder. Schedule it with cron, for example daily at 2 am:

```
0 2 * * * cd /path/to/calldesk && sqlite3 data/calldesk.db ".backup 'backups/calldesk-$(date +\%F).db'"
```

## Updating

Replace the code files (keep the `data` folder and `.env`), then run `npm install` and restart (`pm2 restart calldesk`, or `docker compose up -d --build`).

---

## Project layout

```
server.js            API and web server (Express), health check at /healthz
render.yaml          Render Blueprint (see DEPLOY.md)
DEPLOY.md            Render deployment guide
src/db.js            Database tables (SQLite)
src/env.js           Reads .env
scripts/user.js      Command-line account tools
public/index.html    App page and styles
public/app.js        App logic (screens, call logging, import, charts)
```

Excel files are read in the browser with SheetJS (served from `node_modules/xlsx`), so contact files never have to be stored on the server. Only the rows are sent.

## API summary

In the database, admins have the role value `manager` and salespeople `intern`. The API accepts `admin` / `salesperson` as well. The words shown on screen come from the team label in Settings.

All routes are under `/api` and use a session cookie after sign-in.

| Method | Route | Who | Purpose |
|---|---|---|---|
| POST | `/auth/login`, `/auth/logout`, `/auth/password` | all | Sign in, sign out, change password |
| GET | `/me` | all | Current user |
| GET | `/contacts`, `/files` | salesperson (admin with `?intern=id`) | Contact sheet and imported files |
| POST | `/files` | salesperson | Import `{name, rows:[{name, company, phone, city, extra}]}` |
| DELETE | `/files/:id` | owner or admin | Remove a file with its contacts and calls |
| POST | `/contacts/:id/calls` | salesperson | Log a call |
| DELETE | `/contacts/:id` | owner or admin | Delete one person and their calls |
| PATCH | `/me` | all | Change own name |
| GET | `/team` | admin | All salespeople with their contacts and files |
| GET/POST/PATCH/DELETE | `/users` | admin | Manage accounts: POST `{name, username, password, role: "admin" or "salesperson"}` |
| GET/PUT | `/settings` | all / admin | Daily call target and team label |
| GET | `/export` | salesperson (admin with `?intern=id`) | CSV download |
| GET | `/backup` | admin | Download a copy of the database |
| GET | `/healthz` (no `/api`) | anyone | Health check |

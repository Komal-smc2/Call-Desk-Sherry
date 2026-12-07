# Deploying CallDesk on Render

This guide puts CallDesk online at a `https://….onrender.com` address (or your own domain) in about 15 minutes.

## Before you start: the one thing that matters

CallDesk keeps all its data (users, contacts, calls) in a single SQLite database file. Render wipes a service's files on every deploy and restart. The only way to keep the file is a **persistent disk**, and **only paid instance types can have one**.

- **Use a paid instance with a disk** (the included `render.yaml` sets up a Starter instance with a 1 GB disk). This is the setup for real use. 1 GB holds hundreds of thousands of calls.
- **The free plan is for a quick look only.** It has no disk, so every deploy, restart or sleep wipes all users and contacts. Free services also go to sleep after 15 minutes without visitors and take up to a minute to wake.

For current prices, see [render.com/pricing](https://render.com/pricing). You pay for the instance plus the disk's size.

---

## Step 1: Put the code on GitHub

Render deploys from a Git repository (GitHub, GitLab or Bitbucket).

1. Create a new **private** repository on GitHub, for example `calldesk`.
2. In the unzipped `calldesk` folder, run:

```bash
git init
git add .
git commit -m "CallDesk"
git branch -M main
git remote add origin https://github.com/YOUR-ACCOUNT/calldesk.git
git push -u origin main
```

The included `.gitignore` keeps `node_modules`, `data` and `.env` out of the repository, so no passwords or local data get pushed.

---

## Step 2 (recommended): Deploy with the Blueprint

The repository contains `render.yaml`, which describes the whole service: build and start commands, health check, the disk, and settings.

1. Sign in at [dashboard.render.com](https://dashboard.render.com).
2. Click **New → Blueprint**.
3. Connect your GitHub account if asked, and pick the `calldesk` repository.
4. Render shows a **calldesk** web service with a disk. It asks for three values:
   - `ADMIN_USERNAME`: the first admin's username, for example `admin` or your email
   - `ADMIN_PASSWORD`: a strong password, 8+ characters
   - `ADMIN_NAME`: the name shown in the app, for example `Meera Shah`
5. Click **Apply** (or **Deploy Blueprint**).

The first build takes 2 to 4 minutes. When the service shows **Live**, open its `https://calldesk-xxxx.onrender.com` link and sign in with the admin username and password. Then go to **Users** to add your salespeople and other admins.

To change the region, edit `region:` in `render.yaml` before creating the Blueprint. It defaults to `singapore`, the closest to India. A region can't be changed after the service exists.

---

## Step 2 (alternative): Create the service by hand

Use this if you'd rather click through the dashboard than use the Blueprint.

1. **New → Web Service**, then pick the repository.
2. Fill in:

| Field | Value |
|---|---|
| Runtime / Language | Node |
| Branch | `main` |
| Region | Singapore (or nearest to your team) |
| Build Command | `npm ci` |
| Start Command | `npm start` |
| Instance Type | Starter or higher (needed for the disk) |

3. Open **Advanced**:
   - **Health Check Path:** `/healthz`
   - **Add Disk:** name `calldesk-data`, mount path `/var/data`, size `1` GB
   - **Environment Variables:**

| Key | Value |
|---|---|
| `NODE_VERSION` | `20` |
| `DB_PATH` | `/var/data/calldesk.db` |
| `COOKIE_SECURE` | `true` |
| `ADMIN_USERNAME` | your admin username |
| `ADMIN_PASSWORD` | a strong password, 8+ characters |
| `ADMIN_NAME` | your name |

4. Click **Create Web Service**.

> `DB_PATH` **must** be inside the disk's mount path (`/var/data/...`). If it isn't, the logs show `WARNING: DB_PATH is not on a Render persistent disk`, and everything is lost on the next deploy.

---

## Step 3: Check it worked

In the service's **Logs** you should see:

```
Created admin "admin" from ADMIN_USERNAME / ADMIN_PASSWORD
CallDesk running on port 10000 (Render)
```

and no `WARNING` line. Open the site, sign in, add one salesperson, then trigger **Manual Deploy → Deploy latest commit**. After the deploy, that salesperson should still be there. That confirms the disk is working.

---

## Your own domain (optional)

1. In the service, open **Settings → Custom Domains → Add Custom Domain**, and enter for example `calls.yourcompany.com`.
2. At your domain provider, add the DNS record Render shows. For a subdomain, that's a **CNAME** pointing to `calldesk-xxxx.onrender.com`.
3. Render issues the HTTPS certificate automatically once DNS is in place (usually within minutes).

---

## Day-to-day

### Updating the app
Push to the `main` branch on GitHub, and Render rebuilds and redeploys automatically. Your data on the disk is untouched. Services with a disk can't do zero-downtime deploys, so the site is unavailable for a few seconds while the new version starts. Deploy outside working hours if that matters.

### Backups
- **Automatic:** Render snapshots the disk once a day. To restore one, open the service's **Disks** page in the dashboard.
- **Manual:** sign in as an admin, open **Settings → Backup → Download backup**. You get a complete copy of the database (`.db` file). Do this before big changes and keep copies off Render.

### Forgotten admin password
Either:
- In **Environment**, set a new `ADMIN_PASSWORD` and add `ADMIN_RESET_PASSWORD` = `true`, then save (Render redeploys). Sign in with the new password, then delete `ADMIN_RESET_PASSWORD` or set it to `false`.
- Or open the service's **Shell** tab and run `npm run user -- password admin 'NewPassword123'`. Other commands: `npm run user -- list`, and `npm run user -- add "Name" username 'Password123' admin`.

Changing `ADMIN_USERNAME` later creates an additional admin with that username. It doesn't rename the existing one.

### Changing settings
**Environment** in the dashboard. Saving triggers a redeploy.

| Variable | Default | Notes |
|---|---|---|
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` / `ADMIN_NAME` | none | First admin, created once at startup |
| `ADMIN_RESET_PASSWORD` | `false` | `true` for one deploy to force `ADMIN_PASSWORD` onto that admin |
| `DB_PATH` | `/var/data/calldesk.db` | Must be under the disk mount path |
| `COOKIE_SECURE` | `true` on Render | Sign-in cookie only over HTTPS. Keep it on |
| `SESSION_DAYS` | `30` | How long people stay signed in |
| `NODE_VERSION` | `20` | Node.js version Render uses |

`PORT` is set by Render automatically. Don't add it.

---

## Troubleshooting

| What you see | Fix |
|---|---|
| Users and contacts disappear after a deploy | No disk, or `DB_PATH` isn't under `/var/data`. Check the logs for the `WARNING` line and the service's **Disks** page |
| `Wrong username or password` for the admin | The admin is created only once. If `ADMIN_PASSWORD` was changed later, use the reset steps above |
| Logs say `No users yet. Set ADMIN_USERNAME and ADMIN_PASSWORD` | Add both variables in **Environment** and save |
| Logs say `ADMIN_PASSWORD must be at least 8 characters` | Use a longer password and save again |
| Build fails on `better-sqlite3` | Make sure `NODE_VERSION` is `20`, then **Clear build cache & deploy** |
| `npm ci` fails saying the lock file is missing | Commit `package-lock.json` (it's included in the zip) |
| Signed in, then sent straight back to sign-in | You're opening the site over plain `http://`. Use the `https://` address |
| Site takes ~1 minute to open | You're on the free plan, which sleeps when idle. Switch to Starter |
| Can't increase instances | Expected. A service with a disk runs as a single instance, which is plenty for a sales team |

---

## What's in the repository for Render

| File | Purpose |
|---|---|
| `render.yaml` | Blueprint: web service, disk at `/var/data`, health check, settings |
| `.node-version` | Pins Node.js 20 |
| `package-lock.json` | Exact dependency versions for `npm ci` |
| `server.js` | Reads `PORT` from Render, serves `/healthz`, shuts down cleanly on deploys, warns if the database isn't on the disk |

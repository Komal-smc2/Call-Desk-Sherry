# CallDesk update: campaign names + high-priority contacts

## What changed

| File | Change |
|---|---|
| `src/db.js` | Two new columns, added automatically on start-up: `files.campaign`, `contacts.priority` |
| `server.js` | Campaign saved on import; `PATCH /api/files/:id` (rename campaign); `PATCH /api/contacts/:id` (high priority on/off); CSV export starts with **Campaign** and **Priority** columns |
| `public/app.js` | Campaign box on import, Rename on the Import page, campaign filter, star button, "High priority" filter, starred contacts first in the call queue |
| `public/index.html` | Star icon and styles |
| `scripts/smoke-test.js` | 9 new checks (77 in total) |
| `README.md`, `DEPLOY.md` | Docs updated (77 checks, new API routes) |

No new packages, no new environment variables, nothing to change in Render or Supabase settings.

## Deploy steps (Render + Supabase)

1. **Back up first.** Sign in as admin → **Settings → Download backup**. Keep the file.
2. **Copy the files in.** Put each file from this folder into your CallDesk project at the same path, replacing the old one (`UPDATE.md` doesn't need to be copied).
3. **Test on your computer** (optional but recommended): in the project folder run `npm test`. It should end with `PASSED: 77 passed, 0 failed`. It uses a throwaway database and never touches Supabase.
4. **Push to GitHub:**
   ```
   git add .
   git commit -m "Campaign names and high-priority contacts"
   git push
   ```
   Render redeploys on its own (about 2–4 minutes). Watch **Render → your service → Events/Logs**.
5. **Check the logs** show `Database: PostgreSQL at ...` and no errors. On this first start CallDesk adds the two new columns to Supabase by itself; existing data is untouched.
6. **Check in the app:**
   - Import page: the new **Campaign name** box appears; older lists show their file name as the campaign (use **Rename** to change it).
   - Open a contact → **Mark high priority** → a star appears and the contact moves to the top.
   - Contacts → **Export**: the file starts with **Campaign, Priority**.
   - As admin: open a salesperson → open a contact → you can star it too.
7. Optional: in Supabase → **Table Editor**, `files` now has `campaign` and `contacts` has `priority`. RLS stays enabled.

## If something goes wrong

- **Roll back:** Render → your service → **Events** → pick the previous deploy → **Rollback**. The old version simply ignores the two new columns, so it's safe; no database changes need undoing.
- **Data problem:** restore the backup from step 1 with `npm run restore` (see "Backups" in the README).

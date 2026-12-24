# RingCentral recordings, transcripts and AI summaries

When a salesperson calls a customer from RingCentral, CallDesk automatically:

1. **Finds the recording** in your RingCentral call log (it checks every 5 minutes).
2. **Works out who made it** from the RingCentral extension, and **which contact** it was by phone number.
3. **Attaches it to the call she logged** for that contact. Her own notes stay as they are.
4. **Transcribes it** with Whisper and writes a short **AI summary**: what the customer needs, interest (Hot/Warm/Cold), next step and key facts.

On the contact's page, each call shows her notes, then the recording with **Play recording**, the **AI summary**, and **Show transcript**. Admins see the same on every salesperson's contact sheet.

It runs on free services:

| Job | Main (free) | Backup (free) |
|---|---|---|
| Transcript | **Groq**: Whisper Large v3 | **Cloudflare Workers AI**: Whisper Large v3 Turbo |
| Short summary | **Groq**: Llama 3.3 70B | **Cloudflare Workers AI**: Llama 3.3 70B |

One Groq key does both jobs. The Cloudflare backup is optional. When Groq hits its free limit or is down, CallDesk switches to Cloudflare automatically, for transcripts and summaries separately. If both are at their limits, calls wait and are picked up later. Nothing is lost.

> Note the spelling: **Groq** (groq.com) is the free AI service used here. It's a different company from **Grok** (xAI), whose API is paid.

---

## What you need

- A RingCentral plan that **records calls**. Turn on **Automatic Call Recording** for the salespeople in the RingCentral Admin Portal (or they press Record on each call). CallDesk can only fetch calls RingCentral actually recorded.
- A RingCentral **admin** login (to read every salesperson's calls).
- A free **Groq** account for transcripts and summaries.

> **Consent:** recording phone calls may require telling the other person or getting their consent where you operate. RingCentral can play an automatic "this call is being recorded" announcement. Check what applies to you.

---

## Step 1: Create the RingCentral app (about 5 minutes)

1. Go to **[developers.ringcentral.com](https://developers.ringcentral.com)** and sign in with your **RingCentral admin** account.
2. **Console → Apps → Create App** → choose **REST API App**.
3. Fill in:
   - **Name:** CallDesk
   - **Auth:** **JWT auth flow**
   - **Security / access:** **Private**, *"only callable using credentials from the same RingCentral account"*
   - **App permissions:** `ReadCallLog`, `ReadCallRecording`, `ReadAccounts`
4. Create it, then open the app's **Credentials** (Production). Copy the **Client ID** and **Client Secret**.
   - If the app only shows Sandbox credentials, use the console's option to get production credentials for the app. Private apps for your own account are usually available right away.

## Step 2: Create a JWT credential

1. In the Developer Console, click your name (top right) → **Credentials** → **Create JWT**.
2. Allow it for **this app only** (or all apps), and **Production**. No expiry is simplest; if you set one, remember to renew it.
3. Copy the JWT (a long string). It acts like a password for the admin account, so keep it secret.

The JWT must belong to a **RingCentral admin** (or a user allowed to see the company call log), so CallDesk can read every salesperson's calls.

## Step 3: Get a free Groq API key

1. Go to **[console.groq.com](https://console.groq.com)** and sign up. No card is needed.
2. **API Keys → Create API Key**, and copy it (it starts with `gsk_`).

Free-tier limits for Whisper are 20 requests a minute, 2,000 a day, and **8 hours of audio a day** (2 per hour), with files up to 25 MB. That covers a team making a few hundred calls a day. If you go over, CallDesk waits and continues later. Nothing is lost. Groq's terms say it doesn't train on your data.

## Step 3b (optional, recommended): Free backup with Cloudflare

1. Sign up free at **[dash.cloudflare.com](https://dash.cloudflare.com)**. No card is needed, and you don't need a website on Cloudflare.
2. Copy your **Account ID**: in the dashboard, open **AI → Workers AI**, or see it in the URL (`dash.cloudflare.com/<account-id>/...`).
3. **My Profile → API Tokens → Create Token** → use the **Workers AI** template (permission *Workers AI: Read/Edit*) → create, and copy the token.

Cloudflare's free allowance is 10,000 "neurons" a day (resets at 00:00 UTC). Whisper Turbo uses about 47 per audio minute, so roughly **3 hours of calls a day** as a backup, plus summaries. Recordings up to 20 MB go to Cloudflare. Bigger ones stay with Groq.

## Step 4: Add the settings and restart

**On Render:** service → **Environment** → add the variables below → **Save** (it redeploys).
**On your own server:** add them to `.env` and restart.

| Variable | Value |
|---|---|
| `RC_CLIENT_ID` | Client ID from step 1 |
| `RC_CLIENT_SECRET` | Client Secret from step 1 |
| `RC_JWT` | JWT from step 2 |
| `GROQ_API_KEY` | Key from step 3 |
| `CF_ACCOUNT_ID` | Account ID from step 3b (optional backup) |
| `CF_API_TOKEN` | API token from step 3b (optional backup) |

Optional:

| Variable | Default | What it does |
|---|---|---|
| `RC_POLL_MINUTES` | `5` | How often to check RingCentral |
| `RC_MIN_SECONDS` | `20` | Shorter calls (missed, voicemail) aren't transcribed |
| `RC_LOOKBACK_HOURS` | `24` | How far back the very first check looks |
| `RC_STORE_AUDIO` | `false` | `true` also saves each recording on the server's disk (otherwise it plays straight from RingCentral). **Keep `false` on Render**: with Supabase there's no disk there, so copies would be lost on each deploy |
| `TRANSCRIBE_LANGUAGE` | auto | `hi` for Hindi, `en` for English. Auto-detect handles mixed Hindi/English well; set this only if transcripts come out in the wrong script |
| `TRANSCRIBE_MODEL` | `whisper-large-v3` | `whisper-large-v3-turbo` is faster but a little less accurate |
| `SUMMARY_MODEL` | `llama-3.3-70b-versatile` | Any chat model your provider offers |
| `AI_BASE_URL` / `AI_API_KEY` | Groq | To use OpenAI or another OpenAI-compatible service as the main provider instead |
| `CF_TRANSCRIBE_MODEL` / `CF_SUMMARY_MODEL` | Whisper v3 Turbo / Llama 3.3 70B | Backup models on Cloudflare |

## Step 5: Link salespeople to their extensions

Open **Users** in CallDesk. The new **RingCentral extension** column is filled in automatically when a CallDesk username is the same as that person's RingCentral email. For anyone else, pick their extension from the list. Calls from extensions not linked to anyone in CallDesk are ignored, so they don't use your free quota.

## Step 6: Check it

**Settings → RingCentral recordings** shows how many calls were transcribed, how many are waiting, any errors, and when it last checked. It also shows the **Main** and **Backup** services, how many calls each handled, and whether one is at its free limit and when it's back. Each transcript also says which service made it. **Check now** runs a check immediately. Recordings normally appear 5 to 10 minutes after a call ends.

---

## How matching works

- **Salesperson:** from the RingCentral extension that made or took the call.
- **Contact:** the last 10 digits of the customer's number are compared with the phone numbers in that salesperson's contacts, so `+91 98220 10000`, `9822010000` and `098220-10000` all match.
- **Logged call:** the recording is attached to the call she logged for that contact closest to the time of the call (from 15 minutes before it started up to 6 hours after it ended). If she hasn't logged it yet, the recording shows on the contact's page as "Not logged yet" and attaches itself when she logs the call.
- **No matching contact** (e.g. the number isn't in her list): the call appears on her **Today** page under *Recorded calls not matched to a contact*, with an **Attach** button to pick the right person.

## Notes

- **Transcripts aren't perfect.** Whisper doesn't label who is speaking, and names or product terms can be misheard. The AI summary is a quick read, not a record. The recording is the source of truth.
- **Recordings stay in RingCentral.** CallDesk plays them straight from RingCentral, so it can play them for as long as your RingCentral plan keeps them. Transcripts and summaries are saved in your database (Supabase), so they stay even after RingCentral deletes the audio.
- **One instance.** The check runs inside the web server. Run one Render instance (the default) so two copies don't check RingCentral at the same time.

## Troubleshooting

| What you see | Fix |
|---|---|
| "RingCentral sign-in failed" | Check `RC_CLIENT_ID`, `RC_CLIENT_SECRET` and `RC_JWT` are the **production** ones and the JWT is allowed for this app and hasn't expired |
| "RingCentral 403 … ReadCallLog / ReadCallRecording" | Add those permissions to the app in the Developer Console |
| Nothing appears | Check calls are actually recorded in RingCentral, the salesperson's extension is linked on **Users**, and the call is longer than `RC_MIN_SECONDS` |
| Recording shows but "Transcribing…" never finishes | `GROQ_API_KEY` missing or wrong (see **Settings**), or every service hit its free daily limit (it continues later; adding the Cloudflare backup helps) |
| "Cloudflare … Authentication error" | Check `CF_ACCOUNT_ID` and that `CF_API_TOKEN` has the Workers AI permission |
| "Recording is too large for the free transcription services" | Very long call (well over an hour): over 25 MB for Groq and 20 MB for Cloudflare |
| Recording plays for some calls but "RingCentral no longer has this recording" for old ones | Your RingCentral plan deleted it. The transcript and summary are still in CallDesk |
| Call shows under "not matched" | The phone number in your contact list is different from the one dialled. Attach it, and fix the number in your file next time |

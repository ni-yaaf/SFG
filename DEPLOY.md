# SFG Finance — Put Your App Online (24/7, Under Your Own Account)

This guide takes you from the code in this folder to a live, private website
that only you can sign in to. No programming knowledge needed — just follow
the clicks. Total time: about 20–30 minutes.

**What you'll end up with**

- Your finance app running around the clock at an address like
  `https://sfg-finance.up.railway.app`
- Your data stored on your own account (a private disk that only your app uses)
- Automatic backups you can download any time from inside the app

**What it costs:** about **US$5/month** (Railway Hobby plan — the smallest paid
plan; it already includes the server and the private disk). Genuinely $0
options exist — see ["Hosting at zero cost"](#hosting-at-zero-cost-honest-options)
below.

---

## Why not Firebase?

Firebase was checked for this app and is not a good fit — here is the honest
reason in one paragraph: your app keeps its books in a built-in transactional
database (SQLite) that is inseparable from the accounting engine (the part that
passed all 17 integrity tests — balanced ledgers, guarded reversals, correct
stock valuations). Firebase's database (Firestore) works very differently and
would force a complete rewrite of that engine, with real risk of accounting
bugs. Firebase Hosting also cannot hold this app's database — your books would
disappear on every restart. So instead we host the app **unchanged** on Railway
— every guarantee stays intact, and your data moves in and out as backup files
you control.

---

## Hosting at zero cost (honest options)

First, what does **not** work, so you don't spend an evening on it:

- **GitHub Pages** only serves *static files* (HTML/CSS/JS produced ahead of
  time). SFG Finance is a *live server application* — sign-in (NextAuth), the
  SQLite accounting engine and the API routes all need a running Node process
  and a writable disk. GitHub Pages cannot run any of that, so it can never
  host this app.
- **Free tiers of Render / Vercel / Netlify** can run the server but give you
  **no persistent disk** — the SQLite file is wiped whenever the service
  sleeps or restarts. Fine for a demo, fatal for a ledger.

What actually works at US$0:

1. **Oracle Cloud "Always Free"** (the real always-free cloud): you get a
   small ARM VM (up to 4 cores / 24 GB RAM) and 200 GB disk, free forever,
   running in *your* account. Install Docker, run this app's container, point
   a free domain or IP at it. This is the only big-cloud option that is
   genuinely $0 with a persistent disk. Downsides: signup requires a credit
   card (for identity, not charged), and popular regions sometimes run out of
   free capacity — you may need to retry.
2. **Self-host on an always-on PC** (home or office): any spare computer runs
   the Docker container; you reach it from your phone/laptop via a free
   **Cloudflare Tunnel** (no open ports, no domain cost). Downsides: the app
   is only as available as that computer and your power/internet.
3. **Railway Hobby (US$5/mo)** — what this guide walks through. You pay for
   zero-maintenance: deploys from GitHub, snapshots, no server to babysit.

Our honest recommendation: start on Railway to get running today, and if the
$5 matters, move to Oracle Always Free with the same Docker image — the app,
backups and data move as-is. Whichever you choose, **keep the GitHub repo
private** and keep taking the in-app JSON backups.

---

## Step 1 — Put the code on GitHub (≈5 minutes)

**This folder is already a git repository** — everything is committed and
ready. You only need to publish it.

**With GitHub Desktop (recommended):**

1. You already have a GitHub account — just install **GitHub Desktop** from
   [desktop.github.com](https://desktop.github.com) and sign in.
   (Skip this if you already have it.)
2. Click **File → Add local repository…** → choose this folder
   (`sfg-finance`). It is recognized as a repository immediately.
3. Click **Publish repository** → keep the name `sfg-finance`, keep
   **Private** checked → **Publish**.

**Or with the command line** (if you have git installed):

```bash
# after creating an EMPTY private repo named sfg-finance on github.com:
cd sfg-finance
git remote add origin https://github.com/<your-username>/sfg-finance.git
git push -u origin main
```

## Step 2 — Put it online with Railway (≈10 minutes)

1. Go to [railway.app](https://railway.app) → **Login** → **Login with GitHub**
   (approve the permission).
2. Click **New Project** → **Deploy from GitHub repo** → pick `sfg-finance`.
   Railway sees the `Dockerfile` and builds everything automatically
   (first build takes ~5 minutes).
3. **Pick a region close to you** when asked (e.g. Singapore if offered,
   otherwise Europe or US — see the note on Gemini below).
4. Click your service → **Settings → Networking → Generate Domain**.
   You now have an address like `https://sfg-finance-production.up.railway.app`.
   Open it — you'll see the sign-in page of your app.

## Step 3 — Add the private disk (1 minute, important)

1. In Railway, click your service → **Settings → Volumes → New Volume**.
2. Mount path: **`/app/db`** → Create.

This is where your database and uploaded documents live. It survives restarts
and redeploys. *(The first boot after this will run the setup wizard.)*

## Step 4 — Set the two required settings (2 minutes)

In Railway, open your service → **Variables** → add these:

1. `NEXTAUTH_SECRET` — any long random text, e.g. mash your keyboard for 40
   characters (no spaces). This encrypts your sign-in session.
2. `NEXTAUTH_URL` — the address from Step 2, e.g.
   `https://sfg-finance-production.up.railway.app` (no trailing slash).

Railway redeploys automatically after you save.

## Step 5 — First sign-in

Open your app address:

- **Starting fresh:** the setup wizard appears — create your administrator
  account (your Gmail + a password), add your real cash box and bank accounts
  with opening balances.
- **Moving your existing data:** sign in → **Settings → Backup & Restore** →
  upload the JSON backup file you exported from the other copy.

Change your password any time in **Settings → Security**.

## Step 6 — Daily care (2 habits)

1. **Backups:** once a week, **Settings → Backup & Restore → Download JSON
   backup** and keep the file (e.g. email it to yourself). This single file
   restores everything.
2. **Updates:** any time the code changes, Railway rebuilds automatically from
   GitHub — you don't do anything.

---

## Notes

- **Private by design:** nobody can see your figures without signing in — the
  app blocks every page and API for visitors who aren't you.
- **Gemini AI:** your Gemini API key is already saved in Settings. Note that
  Google blocks the Gemini API from some regions — if you pick a **US or EU**
  region in Step 2, the Gemini analyst will work; from Asia regions it may
  show Google's "location not supported" message. The built-in analyst works
  everywhere the app runs.
- **Costs:** Railway Hobby plan ~US$5/month (server + private disk included).
  Your data usage is tiny (a few MB), so there are no surprise bills.
- **You own everything:** the code is in your GitHub, the app runs in your
  Railway account, and your data exports as files you keep. You can leave or
  move hosts any time.
- **Want your own web address later?** (e.g. `finance.sfg.mv`) — add a custom
  domain in Railway → Settings → Networking, then update `NEXTAUTH_URL` to
  match.

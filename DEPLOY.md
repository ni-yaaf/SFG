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
plan; it already includes the server and the private disk).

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

## Step 1 — Put the code on GitHub (≈10 minutes)

GitHub is where your code lives. Your app's folder is this one (the project
zip you received).

**Easiest way — GitHub Desktop:**

1. Create a free account at [github.com](https://github.com)
   (click **Sign up** — you can use your Google account).
2. Install **GitHub Desktop** from [desktop.github.com](https://desktop.github.com)
   and sign in.
3. Click **File → Add local repository…** → choose this folder.
   It will say it's not a repository yet → click **create a repository** →
   name it `sfg-finance` → **Publish repository** (keep it **Private**).

**Without installing anything** (works too, but slower):

1. Sign in to github.com → click **+** (top right) → **New repository** →
   name it `sfg-finance` → **Private** → **Create**.
2. On the repo page click **Add file → Upload files** and drag the contents of
   this folder in (upload in a few batches if needed) → **Commit changes**.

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

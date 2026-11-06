# SFG Finance & Operations

The complete finance & operations system for **Saimaa Family Group (SFG)** — a
family fishing business in Velidhoo, Noonu Atoll, Maldives.

Double-entry accounting built for real bookkeeping: every entry balanced, every
report derived from the same journal, corrections only through guarded
reversals. Designed to be run by the owner, not an accountant.

## What's inside

| Area | Highlights |
|---|---|
| **Accounting engine** | Double-entry journal, 38-account chart, draft → review → post flow, immutable posted entries, guarded mirror reversals |
| **Fishery operations** | Fishing trips, catches by species, weighted-average stock costing, dispatch to the Malé agent on consignment, agent settlements |
| **Money in / out** | Daily entry, sales & invoices, partial payments, expenses with division allocation (shared costs split by %), recurring transactions |
| **Credit & banking** | Customer / supplier / loan subledgers (given & taken, installment schedules), multiple cash boxes & bank accounts, CSV statement import, explicit-difference reconciliation |
| **Insight** | 11 report families + ratio analysis, budgets vs actuals, audit log of every action, AI financial analyst (built-in, or bring your own Gemini key) |
| **Safety** | Integer-cents arithmetic (no floating-point drift), one-click demo dataset purge, full JSON backup / restore, XLSX / CSV / PDF exports |

All amounts in **MVR**, stored as integer cents. Fiscal year January–December.

## Tech stack

Next.js 16 (App Router, standalone output) · React 19 · TypeScript · Tailwind
CSS 4 · shadcn/ui · Prisma 6 + SQLite · NextAuth 4 (credentials) · Zod ·
Recharts · z-ai-web-dev-sdk

## Run it locally

```bash
bun install
bunx prisma db push          # create the SQLite database
bun run dev                  # http://localhost:3000
```

First run opens a setup wizard: create the administrator, add your cash box /
bank accounts with opening balances. No default credentials exist.

## Deploy (24/7)

See **[DEPLOY.md](DEPLOY.md)** — push this repo to GitHub, connect Railway,
attach the `/app/db` volume, set two variables. A Dockerfile is included.

## Data ownership

Your books live in a single SQLite file plus uploaded documents under `db/`.
Settings → Backup & Restore exports everything as one JSON file you keep.

---

*Private repository. Built for SFG's own use — not for redistribution.*

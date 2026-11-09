# SFG Finance & Operations

The complete finance & operations system for **Saimaa Family Group (SFG)** — a
family fishing business in Velidhoo, Noonu Atoll, Maldives.

Double-entry accounting built for real bookkeeping: every entry balanced, every
report derived from the same journal, corrections only through guarded
reversals. Designed to be run by the owner, not an accountant.

## What's inside

| Area | Highlights |
|---|---|
| **Accounting engine** | Double-entry journal, 40-account chart, draft → review → post flow, immutable posted entries, guarded mirror reversals. **64-bit money columns** (no MVR 21.47 M per-amount cap) |
| **USD / FX** | Enter sales, purchases, payments, loans and agent settlements in USD; a dated exchange-rate table converts to MVR (the book currency). **Currency compatibility is enforced on every bank line** — a USD entry into an MVR account is booked as a conversion-before-deposit (the MVR account never claims USD holdings), and an MVR entry into a USD account is rejected with guidance. Cross-currency transfers/deposits/withdrawals post as **explicit exchanges** (rate required; the FX difference goes to 4210). Realized FX gain/loss posts to 4210 when USD receivables/payables settle at a different rate; USD bank accounts **and open USD receivables/payables** revalue to the latest rate (4211) with a reverse-previous pattern — a later settlement withdraws its own revaluation first, so nothing is ever counted twice |
| **Fishery operations** | Fishing trips, catches by species, weighted-average stock costing, dispatch to the Malé agent on consignment, agent settlements |
| **Money in / out** | Daily entry, sales & invoices, partial payments, expenses with division allocation (shared costs split by %), recurring transactions |
| **Credit & banking** | Customer / supplier / loan subledgers (given & taken, installment schedules), multiple cash boxes & bank accounts, CSV statement import, explicit-difference reconciliation |
| **Insight** | 11 report families + ratio analysis, budgets vs actuals, audit log of every action, AI financial analyst (built-in, or bring your own Gemini key) |
| **Safety** | Integer-cents arithmetic (no floating-point drift), Gemini key encrypted at rest (AES-256-GCM), upload allowlist + **magic-byte content checks**, setup rate limiting, one-click demo dataset purge, full JSON backup / restore (includes the exchange-rate table), XLSX / CSV / PDF exports |
| **Self-verification** | **26-scenario accounting self-test** (Settings → Self-test): balanced entries, trial balance, A = L + E, recognition rules, loans & interest, FIFO payments, consignments, weighted-average inventory, depreciation, divisions, recurring, reversals, duplicates — plus USD/FX settlement, revaluation, rate lookup, 64-bit money, **bank-account currency compatibility, cross-currency exchanges and AR/AP revaluation with settlement interplay**. Runs in a rolled-back transaction, never touches real data. An independent end-to-end script drives the live app through its HTTP API and ties out every statement against hand-computed figures |

All book amounts in **MVR**, stored as 64-bit integer cents. Transactions may
be entered in **USD** (converted at a dated rate; the MVR books always
balance). Fiscal year January–December.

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
bank accounts with opening balances. A bank account can be created as a
**USD account** right in the wizard — enter the opening balance in USD and
the rate you used; it is revaluable and exchangeable from day one. No default
credentials exist.

## Verify it yourself

The verification toolchain ships in `scripts/` — every claim below can be
re-run against a live instance:

```bash
SFG_ADMIN_EMAIL=... SFG_ADMIN_PASSWORD=... \
  node scripts/run-selftest.mjs [baseUrl]        # 26 accounting scenarios via /api/selftest (rolled back, nothing is written).
                                                #   Credentials come from the environment for each run — never hardcoded.
bash scripts/run-e2e-isolated.sh                 # E2E suite on a DISPOSABLE database: 67 hand-computed tie-outs,
                                                #   a randomly generated test administrator, then the throwaway
                                                #   database is discarded automatically
bash scripts/run-clean-install-phases.sh         # fresh DB + standalone server: wizard/auth/currency guard (19),
                                                #   then restart: persistence + backup→mutate→restore (10)
bash scripts/verify-reset-safety.sh              # proves the destructive reset refuses every attack path:
                                                #   unmarked/moved-marker DBs, the real book itself, a byte copy of
                                                #   it, non-designated locations, a forged marker, a symlink — and
                                                #   that a sentinel in the REAL db/storage survives every
                                                #   disposable reset — and resets only a marked throwaway
node scripts/verify-sfg-e2e.mjs [baseUrl]        # the E2E suite alone (refuses a book that already has transactions)
node scripts/verify-clean-install.mjs <url> --phase1|--phase2  # the phases alone
```

The E2E suite posts its own data and must run against a disposable database —
`run-e2e-isolated.sh` creates one, runs the suite against a standalone
production build, and discards it afterwards. It refuses to start if the
target book already has transactions, so it can never pollute real records.
The self-test runs inside a database transaction that is always rolled back
and signs in with credentials passed for that run only
(`SFG_ADMIN_EMAIL` / `SFG_ADMIN_PASSWORD`); the disposable-database suites
generate a random throwaway administrator per run (`SFG_TEST_EMAIL` /
`SFG_TEST_PASSWORD` overrides exist for CI). No real or reusable credentials
exist anywhere in these scripts, and log output redacts the live account.

**Destructive reset**: `scripts/reset-test-database.mjs` deletes ALL business
records in whatever database it is pointed at, so it is deliberately almost
impossible to point at anything real. It refuses to run unless ALL of these
hold: an explicit `DATABASE_URL`; a target inside a designated disposable-test
location (`e2e-test/`, `clean-test/` or the system temp dir — the live book
under `db/` is refused outright, symlinks are resolved, and the rule applies
to `--mark` and the reset alike); a marker table written by `--mark` while
that database was still **empty** (`--mark` refuses any database that already
has a single row, so a byte copy of the real book can never be marked), the
marker bound to that exact file's path; and `--confirm-destroy-everything`.

Uploaded documents are isolated per environment: production files stay in
`db/storage`, while the disposable test environments point their servers at
their own storage directories (`SFG_STORAGE_DIR` → `e2e-test/storage`,
`clean-test/storage`). The reset removes document files only from a storage
directory that verifiably sits inside the SAME disposable environment as the
database being reset (symlinks resolved); the production store — and any
location that cannot be positively verified — is never touched.

`scripts/verify-reset-safety.sh` demonstrates every refusal path end to end —
including marking the real book itself, marking a byte copy of it, a
hand-forged perfect marker outside the designated locations, and a sentinel
file in the real `db/storage` surviving every disposable reset (even when
`SFG_STORAGE_DIR` deliberately aims at the production store, or reaches it
through a symlink). Never mark a database that holds real SFG records;
export a backup instead.

Actual execution logs for this delivery are in `test-logs/` (not just claims).
Latest recorded runs (2026-11-09, round 9): self-test **26/26 PASS**, E2E
**67/67 PASS** on a disposable database with a randomly generated throwaway
administrator, clean-install **19/19 + 10/10 PASS**, reset-safety **29/29
PASS** (every refusal path of the destructive reset, including marking the
real book itself, marking a byte copy of it, non-designated locations, a
hand-forged marker and a symlink aimed at the real book — plus the
document-storage isolation checks: a sentinel in the real `db/storage`
survives every disposable reset, while a verified same-environment storage
directory is cleaned), `tsc --noEmit` **0 errors**, ESLint **clean**,
production build **green** (zero suppression flags). No credentials,
personal email addresses or account names appear in any log.

The account role is a display title, not a permission: the app is single-user
(every signed-in user is the owner), and the `role` field is what the sidebar
shows under the name — set it to whatever the owner wants to see (e.g.
"CEO and Owner"). The name and role are read from the account record on each
page load, so updating them shows up without signing in again.

## Deploy (24/7)

See **[DEPLOY.md](DEPLOY.md)** — push this repo to GitHub, connect Railway,
attach the `/app/db` volume, set two variables. A Dockerfile is included.

## Data ownership

Your books live in a single SQLite file plus uploaded documents under `db/`.
Settings → Backup & Restore exports everything as one JSON file you keep.

---

*Private repository. Built for SFG's own use — not for redistribution.*

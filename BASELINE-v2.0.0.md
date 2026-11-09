# SFG Finance & Operations — v2.0.0 frozen baseline

Date frozen: 2026-11-09 · Status: **frozen baseline (recommended by the round-9 audit)**

This file is the freeze record for the v2.0.0 baseline. The application code in
this baseline is **byte-identical to commit `b87248d`** — the round-9
document-storage-isolation source that was audited and accepted. The only
content added on top of the audited tree is this file.

## What is frozen

- The full application: accounting engine (BigInt amounts, double entry,
  MVR/USD dual currency, FX revaluation), all modules, the document store
  (`db/storage` in production, per-environment disposable stores in tests),
  the test/verification toolchain, and `test-logs/` (the executed round-9
  evidence, commit `6ac9be4`).
- The reset tooling safety model as audited: designated disposable locations
  only, empty-database marking, path-bound markers, symlink resolution, and
  document-file deletion only from a storage directory verifiably inside the
  same disposable environment as the target database — anything unverifiable
  is left untouched.

## Verification evidence

Round-9 executed battery (logs in `test-logs/`, dated 2026-11-09, commit
`b87248d`): `tsc` 0 errors · ESLint clean (`--max-warnings=0`) · production
build green · accounting self-test **26/26** · end-to-end accounting
**67/67** · clean install **19/19** · restart persistence + backup → mutate →
restore **10/10** · reset-safety **29/29**.

Freeze confirmation (2026-11-09, this exact tree, re-executed at freeze time):
all seven phases green with identical results — `tsc` exit 0, ESLint exit 0,
build exit 0, self-test **26/26**, E2E **67/67**, clean-install **19/19 +
10/10**, reset-safety **29/29** (including: the sentinel planted in the real
`db/storage` survives every disposable reset; the real book is byte-identical
afterwards). The confirmation log ships with the delivery next to this
repository, not inside it, so the tracked tree stays byte-identical to the
audited state.

## Freeze policy

1. **No speculative changes.** Further changes are made only for specific
   defects or concrete production requirements (hosting, backups, restore
   drills, production authentication, opening balances) — not for imagined
   improvements. This follows the round-9 audit recommendation.
2. **Test tooling is development-only.** The reset/safety suite (including the
   check that plants a sentinel inside `db/storage`) is run only in a
   controlled development environment with correct project permissions. It is
   never deployed to a production server.
3. **Production storage stays where it is.** `SFG_STORAGE_DIR` remains unset
   in production; only disposable test environments set it.

## Known limitations carried forward (unchanged, by design of the freeze)

Part-paid purchases cannot be settled by a later payment yet; trips and asset
purchases are MVR-denominated; USD loans are not revalued; upload validation
uses first-line magic bytes; exchange rates are entered manually; single-user
authentication. None of these are regressions — they are the audited state,
to be revisited only as specific production requirements demand.

## Tags

- `v2.0.0` — this baseline commit (documentation-only change on top of the
  audited source).
- `audited-round-9` — `6ac9be4`, the exact repository state the round-9 audit
  reviewed (round-9 source + executed logs).

## Integrity

See the delivery notes accompanying the baseline archive for the archive
checksum, the tracked-tree comparison against the audited round-9 zip, and
the secret scan (0 matches: no credentials, personal emails, account names,
`.env`, database files or stray archives).

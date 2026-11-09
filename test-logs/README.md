# SFG round 9 test logs

Actual execution outputs from the round-9 verification battery, run against
repo commit b87248d (the source in this zip). Produced 2026-11-09.

| log | what it shows |
| --- | --- |
| 01-tsc-eslint.txt | tsc --noEmit 0 errors; eslint --max-warnings=0 clean |
| 02-build.txt | production build (standalone, full type checking) exit 0 |
| 03-selftest.txt | 26/26 scenarios PASS on the live dev server; credentials passed via environment and redacted in the log; database unchanged afterwards (rollback isolation — only the self-test history row is added, pre/post states in the log) |
| 04-e2e.txt | 67/67 hand-computed tie-outs PASS on a disposable database with a randomly generated throwaway administrator and its OWN disposable document storage (SFG_STORAGE_DIR=e2e-test/storage), discarded after the run |
| 05-clean-install.txt | fresh-install wizard/auth/currency guard 19/19; restart persistence + backup→mutate→restore 10/10 (throwaway administrator shared by both phases, generated per run; own disposable document storage) |
| 06-reset-safety.txt | 29/29 — the destructive reset refuses: no DATABASE_URL, an unmarked DB without the flag, an unmarked DB WITH the flag, a byte copy of the real book WITH the flag, a marker that belongs to a different file, --mark on the real book itself, --mark on a copy of it, non-designated locations, a hand-forged perfect marker, a symlink aimed at the real book. Round 9 adds the document-storage isolation checks: a sentinel in the REAL db/storage survives every disposable reset (also when SFG_STORAGE_DIR aims at the production store, and through a symlink aimed at it); a verified same-environment storage directory IS cleaned; a database directly in the temp root gets NO file deletion; and the real book + its document store are byte/listing-identical after everything |

Dependencies are NOT bundled in this zip — they are installed with
`bun install` (pinned by bun.lock), as documented in DEPLOY.md. That is a
deliberate choice for a source repository, not an omission.

No personal email addresses, account names or credentials appear in these
logs: the live administrator is redacted (`SFG_ADMIN_EMAIL` from the
environment), the disposable-database runs use randomly generated throwaway
accounts, and the database-state output masks email addresses and names.

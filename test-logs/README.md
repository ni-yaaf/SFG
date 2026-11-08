# SFG round 8 test logs

Actual execution outputs from the round-8 verification battery, run against
repo commit 1afec07 (the source in this zip). Produced 2026-11-08.

| log | what it shows |
| --- | --- |
| 01-tsc-eslint.txt | tsc --noEmit 0 errors; eslint --max-warnings=0 clean |
| 02-build.txt | production build (standalone, full type checking) exit 0 |
| 03-selftest.txt | 26/26 scenarios PASS on the live dev server; credentials passed via environment and redacted in the log; database unchanged afterwards (rollback isolation — only the self-test history row is added) |
| 04-e2e.txt | 67/67 hand-computed tie-outs PASS on a disposable database with a randomly generated throwaway administrator, discarded after the run |
| 05-clean-install.txt | fresh-install wizard/auth/currency guard 19/19; restart persistence + backup→mutate→restore 10/10 (throwaway administrator shared by both phases, generated per run) |
| 06-reset-safety.txt | the destructive reset refuses: no DATABASE_URL, an unmarked DB without/with the flag, a byte copy of the real book WITH the flag, a marker from a different file, --mark on the REAL book itself, --mark on a byte copy of the real book (a database with data can never be marked), --mark outside the designated locations, a hand-forged perfect marker + flag outside the designated locations, and a symlink aimed at the real book; it resets only a properly marked throwaway, and the real book is byte-identical afterwards — 15/15 |

Dependencies are NOT bundled in this zip — they are installed with
'bun install' (pinned by bun.lock), as documented in DEPLOY.md. That is a
deliberate choice for a source repository, not an omission.

No personal data appears in these logs: the live administrator's credentials
are redacted (`SFG_ADMIN_EMAIL` from the environment), account names and
emails are masked in the database-state output (`H*** N***`, `n***@…`), and
the disposable-database runs use randomly generated throwaway accounts.

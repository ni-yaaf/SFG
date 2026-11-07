# SFG round 5 test logs

Actual execution outputs from the round-5 verification battery, run
against repo commit b84e4c7 (the source in this zip). Produced 2026-11-07 13:38:29Z.

| log | what it shows |
| --- | --- |
| 01-tsc-eslint.txt | tsc --noEmit 0 errors; eslint --max-warnings=0 clean |
| 02-build.txt | production build (standalone, full type checking) exit 0 |
| 03-selftest.txt | 26/26 scenarios PASS on the live dev server; database unchanged afterwards (rollback isolation) |
| 04-e2e.txt | 67/67 hand-computed tie-outs PASS on a disposable database, discarded after the run |
| 05-clean-install.txt | fresh-install wizard/auth/currency guard 19/19; restart persistence + backup→mutate→restore 10/10 |

Dependencies are NOT bundled in this zip — they are installed with
'bun install' (pinned by bun.lock), as documented in DEPLOY.md. That is a
deliberate choice for a source repository, not an omission.

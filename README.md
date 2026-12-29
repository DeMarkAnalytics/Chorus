# Evidence: the review flow on a local server

Task c3a2d267 · tested commit `6426a1a7b6a4abc185b8b892391ade77fcf46f7b` · made-up data only

- `screenshots/`: `A1` no reviewer, `B1` reviewer online, `O1`/`M1`/`M2` reviewer offline, `L1`/`M3` reviewer over its plan limit, `old-*` migrated older verdicts. `M*` are managed ideas.
- `log/flow.jsonl`: every scripted call with its answer. `log/daemon.log`: the reviewer's daemon. `log/migration-result.txt`: the 14 migrated verdicts.
- `texts/`: what the test agents were given: hook texts and wake prompts.
- `scripts/`: how the checks were run.

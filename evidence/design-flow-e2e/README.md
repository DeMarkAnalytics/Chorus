# Design flow end to end with the fake design plugin (evidence, not for merge)

Chorus task ff018722. Production builds of `demark/main` at `343f69ac`, and of the fix (PR #184 at `91c95481`) for the `30` to `47` shots, with a throwaway Postgres and
`DESIGN_PLUGIN_FAKE=1`. The setting-off comparison uses a second build, `be6e4c2a`, the last commit before the feature.

- `shots/`: screenshots. `sheet-*` are contact sheets.
- `results/`: script output. `off.diff` compares the same run with the setting off on the two builds; ids and times are replaced.
- `scripts/`: the scripts. The users and the password in them existed only in the throwaway database.

`results/waiver.txt`: the first hidden-idea case there is not valid, because making the project private was refused. `h2.mjs` repeats it correctly, in `results/hidden-idea.txt`.
`results/bypass.txt`: the person's try to verify a design task early stopped at an unclicked dialog. `n.mjs` repeats it, in `results/submit-fix.txt`.
`shots/45-pending-list.png`: the design task listed there ("Waiting 13 min") is from an earlier run whose proposal was approved. The new proposal's own design task is not listed.

`results/merged-main/`: the whole run again on `demark/main` at `641a6fa4`, after PR #184 was merged on top of #178, #179 and #183, with a new database. It includes the output of steps 1 to 7.
In step 7 the copy task was only started, submitted and verified. The fake plugin can't copy frames, so copying real frames is untested.
In `merged-main/waiver.txt` the hidden-idea lines are not valid either; use `merged-main/hidden-idea.txt`.

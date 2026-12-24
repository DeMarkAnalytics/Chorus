# Design flow end to end with the fake design plugin (evidence, not for merge)

Chorus task ff018722. Production builds of `demark/main` at `343f69ac`, and of the fix in the PR for the `40` to `45` shots, with a throwaway Postgres and
`DESIGN_PLUGIN_FAKE=1`. The setting-off comparison uses a second build, `be6e4c2a`, the last commit before the feature.

- `shots/`: screenshots. `sheet-*` are contact sheets.
- `results/`: script output. `off.diff` compares the same run with the setting off on the two builds; ids and times are replaced.
- `scripts/`: the scripts. The users and the password in them existed only in the throwaway database.

`results/waiver.txt`: the first hidden-idea case there is not valid, because making the project private was refused. `h2.mjs` repeats it correctly.

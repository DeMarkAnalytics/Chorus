# Colors in Tasks and the graphs: pictures from the running app

Not for merge. These pictures belong to the task "New colors in Tasks and the graphs" (7ca6779f).

They are from a production build (`next build`, `next start`) of commit `428a952d5` with made-up data
(`scripts/seed.mjs`), taken with headless Chrome at 2x and reduced. Each screen is in light and dark. The theme
is changed on the open page, through the class on `<html>`, without a reload. The page text is in Geist, as the
app loads it. The text on the graph canvas is drawn in the system font, as before this change.

| Screen | Light | Dark |
|---|---|---|
| Task board | `board-light.png` | `board-dark.png` |
| Task list on a phone (390 px) | `list-light.png` | `list-dark.png` |
| Task panel: criteria passed, failed and pending, Pass and Fail, "Cannot verify" | `panel-criteria-light.png` | `panel-criteria-dark.png` |
| Task panel: blocked | `panel-blocked-light.png` | `panel-blocked-dark.png` |
| Task panel: two workers, open criteria | `panel-workers-light.png` | `panel-workers-dark.png` |
| Task panel, Activity tab: review badges and the dots of the activities | `panel-activity-light.png` | `panel-activity-dark.png` |
| Assign dialog, one option chosen | `assign-dialog-light.png` | `assign-dialog-dark.png` |
| "This task is blocked" with "Start anyway" | `start-dialog-light.png` | `start-dialog-dark.png` |
| Criteria dialog of the board (a task with a failed criterion dragged to Done) | `gate-dialog-light.png` | `gate-dialog-dark.png` |
| Task graph (DAG), whole | `dag-light.png` | `dag-dark.png` |
| Task graph, nearer | `dag-near-light.png` | `dag-near-dark.png` |
| Project graph | `graph-light.png` | `graph-dark.png` |
| Project graph, a part at full size | `graph-near-light.png` | `graph-near-dark.png` |
| Project graph, search with results: ring of the current result | `graph-search-light.png` | `graph-search-dark.png` |
| Project graph, search without a result | `graph-no-match-light.png` | `graph-no-match-dark.png` |

## What the scripts read from the page

`scripts/shots.mjs` prints these next to the pictures.

**Project graph, pixels of the canvas that have exactly the value of a role.** Read on one open page: light, then
dark, then light again. The third reading equals the first in every number.

| Role | Light | Dark |
|---|---|---|
| `background` | 3401037 | 3401219 |
| `card` | 350692 | 350884 |
| `kind-idea` | 13390 | 13344 |
| `kind-proposal` | 10827 | 10792 |
| `kind-task` | 12936 | 12925 |
| `kind-document` | 5363 | 5333 |
| `muted-foreground` ("came from" lines) | 3257 | 3204 |
| `status-open-surface` | 510 | 514 |
| `status-to-verify-surface` | 806 | 808 |
| `status-done-surface` | 1611 | 1620 |
| `status-closed-surface` | 1325 | 1333 |
| `info-surface` (also `status-assigned-surface`, the same value) | 2345 | 2347 |
| `success-surface` (also `status-in-progress-surface`, the same value) | 3573 | 3600 |
| `warning-surface` | 5332 | 5332 |
| `secondary` (neutral pills and type tags) | 3556 | 3569 |

**Task graph, computed styles.**

| What | Light | Dark |
|---|---|---|
| `--kind-task` | `#5e7000` | `#849934` |
| Line between two tasks, `stroke` | `rgb(94, 112, 0)` | `rgb(132, 153, 52)` |
| Arrow head, `stroke` and `fill` | `rgb(94, 112, 0)` | `rgb(132, 153, 52)` |
| Dots of the pattern, `fill` (`border`) | `rgb(220, 229, 226)` | `rgb(46, 64, 61)` |
| Pane, `background-color` (`background`) | `rgb(241, 246, 242)` | `rgb(15, 25, 24)` |

**Box with the search.** It is 240 px wide. The word "Documents" ends 16 px before the right edge of the box, and
its label is not cut (`scrollWidth` equals `clientWidth`).

## To take them again

A PostgreSQL database with the migrations applied, its address and `DEFAULT_USER` / `DEFAULT_PASSWORD` in the
`.env` of the checkout, then: `scripts/start.sh`, `node scripts/login.mjs`, `node scripts/seed.mjs`,
`node scripts/shots.mjs board,list,panel,assign,dag,graph,start,gate`. The paths at the top of `scripts/lib.mjs`
and `scripts/start.sh` are those of the machine they ran on.

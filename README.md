# Schedules grid view: qa checkpoint evidence (Chorus task dde4e75f)

Build under test: `demark/main` @ `eb2fd63e`, which contains PR #50 (merged as `4390902`) and design PR #47.
Run on a local dev instance (`next dev`, fresh Postgres DB, port 8671), headless Chrome via Playwright, 31 scripted checks, all passing.
Design reference: `docs/design.pen` frames `sgdL0001` (light) and `sgdD0001` (dark), 1440x1040.

## Screenshots
- `grid-light-1440x1040.png`, `grid-dark-1440x1040.png`: grid view, Grid active
- `grid-light-card-menu-open.png`, `grid-dark-card-menu-open.png`: card menu (Run history / Edit / Delete)
- `list-light-1440x1040.png`, `list-dark-1440x1040.png`: list view
- `03-grid-light-900.png` (2 columns), `14-md-768.png` (grid returns at 768)
- `below-md-390-stored-grid-table-only.png`: stored grid below md renders the table only
- `08-history-dialog.png`, `09-edit-dialog.png`, `10-delete-dialog.png`, `11-readonly-menu.png`, `12b-empty-grid-light.png`

## Behaviour results (all PASS)
default list with nothing stored; toggle persists `chorus_schedules_view_mode`; grid survives reload; 3 columns at 1440, 2 at 900;
exactly one of table/cards mounted, one `Actions for X` trigger per schedule; enabled+task link, paused, failed (no link), never-run (em-dash) and Deployment cards;
Run now, Pause, Resume from card; History, Edit, Delete from the card menu; focus returns to the card menu trigger after History, Edit and Delete-cancel; Delete removes the card;
viewer on a private project: Run now, Pause/Resume, Edit, Delete disabled and History enabled; grid empty state; 767/700/390px with stored grid: table only, toggle hidden; 768px: grid returns; no console or page errors.

## Findings (differences from design.pen; none were fixed here)
Measured in the built UI at 1440x1040 against the frame geometry.

| # | Where | Design | Built | Severity |
|---|---|---|---|---|
| D1 | Card field labels (Project, Assignee, Timing, Next run, Last outcome) | 14px | 12px (`text-xs`) | minor |
| D2 | Card header to first field row | 12px (badge bottom y=38, label y=50) | 24px | minor; cards ~16px taller than the 316px frames for the same content |
| D3 | Card menu button | 32x32 | 36x36 (`size-icon`) | nit |
| D4 | View toggle | 126x34 (segments 60/64) | 132x34 (63/67), left edge 1100 vs 1106 | nit |
| D5 | Colour tokens | accent light `#C67A52`, dark `#C47447`; light card `#FDFDFD`; dark muted text `#B7ADA3` | `#C47B54`, `#BF6F40`; `#FFFFFF`; `#B1A8A0` | token drift (design hex approximates the app tokens) |
| D6 | Dark buttons and filter fill | solid `#211E1B` | translucent token (alpha 0.3) | nit |
| D7 | Dark View toggle stroke | `#2A2A2E` (off-palette; other dark strokes `#49413A`) | border token `#443F3B` | design-side inconsistency; the build is right |
| D8 | Sidebar (outside the grid change) | no "Pending" entry, has "Workspace users" | has "Pending", no "Workspace users" for this user | frame context drift |
| D9 | Card heights | fixed 316 | content-sized, rows stretch to the tallest card (a 4-line name makes the row 354) | by design; the frames do not cover long names |

Matches: card positions and widths (x 254/643/1032, y 136, 373px, radius 12, 16px column gap), title 16/600, badge sizes and variants
(Paused outline, Failed red, Created accent, Deployment pill), cron text 12px/600 accent with the timezone suffix, menu contents and the red Delete,
disabled buttons at opacity 0.5, task link 12px accent.

### Behaviour observations
- B1 (pre-existing, same in list and grid): pressing Escape within ~100 ms of opening Run history from the menu leaves `body{pointer-events:none}`, so the page ignores clicks until reload. Not reproducible with a 400 ms wait, so a human is unlikely to hit it. It is the Radix dropdown to dialog hand-off in the shared History dialog.
- B2 (by design): below md the table is the only view, and at 390px only the Name column is visible without horizontal scroll, so Run now, Pause and the menu need a sideways scroll.

## Tests on the merged build (`eb2fd63e`)
- `tsc --noEmit`: exit 0. `eslint`: 0 errors, 182 warnings (existing).
- `vitest run`: 15187 passed, 5 failed in 4 files.
  - Environmental (known devbox): `embedded-db-integration` Path A and Path B (docker-published ports), `install-local` (needs `.next/standalone`).
  - Load flakes that pass in isolation: `at-time` and `trae-spawner` (182/182 passed when run alone).
- PR #50 approval: kreid-dm APPROVED review https://github.com/DeMarkAnalytics/Chorus/pull/50#pullrequestreview-6304778496, stamp `kreid-dm@9e91495a`.
  The merged head `173433db` is a rebase of that head: `git patch-id` of the two PR commits is identical (`c6b9d285…`).

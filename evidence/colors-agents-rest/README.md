# Color roles in Agents, Pending, Settings and the rest: pictures from the running app

Not for merge. The pictures come from a local build of the task's commit with made-up data, at half size.
Contrast numbers are read from the computed colors of the open page.

| Picture | What it shows |
|---|---|
| `pending-approved-and-app-light.png`, `-dark.png` | Left: the approved picture "Pending, an agent suggests a swarm". Right: the app. The swarm row needs a local build with the swarm switch on, because the switch is off in the code. That change is not in the commit. |
| `pending-light.png`, `-dark.png`, `pending-phone-*.png` | The whole Pending page of the commit as it is (swarm switch off), desktop and 390 px. |
| `agents-approved-and-app-light.png`, `-dark.png` | Left: the approved Agents picture. Right: the app. |
| `settings-light.png`, `-dark.png` | Settings with agents, keys and sessions. |
| `comments-light.png`, `-dark.png` | Comments in the task panel: author tags, send button, mentions, a code block. |
| `setup-welcome-*.png`, `setup-install-*.png` | Setup in a window of 1440 x 900. |
| `setup-install-before-light.png` | The same step with the notice at its old place: it lies over "Skip for now". |
| `api-key-390-before-after-light-dark.png` | Window "Create API Key" at 390 px: before, after in Light, after in Dark. |
| `notifications-light.png`, `-dark.png` | The bell list, five pages of it side by side. |
| `sign-in-callback-error-light-dark.png` | The sign-in callback page with an error: the logo in place of the music note, the error box in the error family (5.02 in Light, 5.50 in Dark). |
| `search-*.png`, `activity-*.png`, `branches-*.png` | Search results, the Activity page, branches and pull requests of an idea. |

## Measured

| Screen | Lowest contrast, Light | Lowest contrast, Dark | Text cut off |
|---|---|---|---|
| Pending (desktop and 390 px) | 5.02 | 4.87 | none |
| Agents | 5.04 | 5.55 | none |
| Settings | 5.04 | 4.87 | none |
| Create API Key, key shown | 4.57 | 4.87 | none |
| Comments in the task panel | 4.57 | 5.50 | none in the panel |
| Setup, four steps | 4.57 | 5.52 | none |
| Notifications | 5.40 | 6.18 | none |
| Search | 5.02 | 5.02 | none |
| Activity | 5.49 | 5.01 | none |
| Branches and pull requests | 5.02 | 5.52 | none |

Disabled controls are not in these numbers. The colors inside a code block come from the code library and are not in them either.

## Setup at 1440 x 900, step "Install"

| | "Skip for now" | Source code notice | Overlap |
|---|---|---|---|
| Before (notice fixed at the bottom of the window) | 845 to 877 px | 872 to 888 px | yes |
| After (notice under the steps) | 845 to 877 px | 957 to 973 px | no |

## Create API Key at 390 px, a key without a hyphen

| | Key box | "Copy" | Sideways scroll |
|---|---|---|---|
| Before | 24 to 475 px, one line | 483 to 543 px, out of view | yes |
| After | 24 to 298 px, two lines | 306 to 366 px | no |

## After the merge of the base (local build of `13e702fa0`)

The base brought the watch of pull requests while this task was in work. Two sheets, each Light and Dark, from the merged head:

- `merged-base-pending-pull-request-light-dark.png`: the new entry on Pending. The kind "Pull request" is a gray pill with an outline, "Ready to merge" is the `success` family with its outline.
- `merged-base-task-pull-request-light-dark.png`: a task with its pull request. The note "not watched" is a `warning` box with its border, and its text names the product from the brand file.

| Read from the page | Light | Dark |
|---|---|---|
| Kind "Pull request" | text `#14211F`, fill `#E7EEEA`, outline `#DCE5E2` | text `#E8F0EC`, fill `#223330`, outline `#2E403D` |
| "Ready to merge" | text `#066F16`, fill `#CEEDCC`, outline `#59A35A` | text `#81C680`, fill `#254125`, outline `#3D793E` |
| Note "not watched" | text `#705D04`, fill `#EEE3BA`, border `#AC9118` | text `#CBB352`, fill `#43390F`, border `#806B04` |
| Pending, lowest contrast of 170 texts | 5.02 | 4.87 |
| Branches and pull requests of an idea, lowest of 84 texts | 5.02 | 5.52 |

## Scripts

`scripts/` has what made the pictures: `db.sh` (throwaway database), `seed.mjs` to `seedc.mjs` (made-up data), `start.sh`, `login.mjs`,
`shotsc.mjs <part,...>` (pictures and the readings above), `code.mjs` (a code block), `loginshots.mjs` (sign-in callback page) and
`evidence.py` (the half-size sheets), and `seedpr.mjs` with `prshots.mjs` (the two sheets after the merge of the base). The paths in them are those of the computer they ran on.

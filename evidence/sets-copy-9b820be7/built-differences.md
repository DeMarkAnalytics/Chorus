# Approved pictures against the built screens (sets of tasks)

> **Note of 2027-01-02, second save.** This file was written before Chorus#361 was merged into `demark/main` (`9e8b7522a`). Two things in it are older than the app now: (1) a comment from Chorus is shown in full, however long, without “...”, “Show more” and “Show less” (`unified-comments.tsx`: `shouldCollapse = !isSystem && …`), and the two Comments frames were drawn again that way; (2) in the list of what a set waits for, a PR that belongs to one task shows the label of “Branches and PRs”; a PR that a set shares keeps “Open”. Where the file names the code at `447e2a7d9`, the commit that counts for the task is the one in the NOTE of “Ideas” ([note-ideas.txt](note-ideas.txt)). Row C2 (“Cancel”) holds for every size of the dialog, not only the phone.

Task: compare the 26 approved frames of draft f6be2095 (revision d7a6af13) with the screens the builders made, and list what differs.

## Sources

| What | Where | Commit |
|---|---|---|
| Approved pictures | pinned snapshots of the 26 frames, 2x, in `approved/<key>.png`; exact texts and numbers from `../draft/jsx/<key>.jsx` | draft revision d7a6af13 |
| Built: idea page, dialog, task panel, Kanban | `origin/feat/task-sets-evidence`, folder `evidence/set-screens` (copies in `ev/screens`, `ev/compare`, mapped copies in `shots/`) | evidence commit `b2677145a` (2026-12-28 03:59 UTC). The README names no code commit. By commit time the build lies between `9fe170adb` (03:14) and `df609dcb1` (03:41) of `feat/task-sets`: this is my reading of the times, not a recorded fact. |
| Built: whole flow | same branch, `evidence/set-flow` (`ev/flow`) | `94f0346b4` (2026-12-29 17:50 UTC) |
| Built: proposal page | `origin/evidence/task-sets-proposal-page-167f6586` (`ev/prop`): sheets with the approved picture left and the built page right | `98c3578d9` (2026-12-27), after code commits `61e038e0e` and `56c608d62` |
| Built: comments from Chorus, notification rows | `origin/feat/task-sets-evidence`, commit `3806bb4b3` (2026-12-27), parent `23ab4551a` (`notices/`) | |
| Code and texts today | `origin/demark/main` = `447e2a7d9` (2027-01-01). The feature is the squash merge `3f0e14006` (#286, 2026-12-30). | |

All built pictures are from a local production build with made-up data. The built pictures use a system sans font; the approved frames use IBM Plex Sans.

`index.json` maps each of the 26 keys to its built picture(s) in `shots/`. Every key has a built picture of the same screen. Three states have no exact built picture: see "Frames without an exact built picture".

How I compared: each pair side by side at full pixels (`pairs/`, `tiles/`), then the numbers of the approved frame from the JSX export against the classes of the component on `origin/demark/main`. Where a row rests on numbers only, it says so.

## Class A: the sets themselves (14 rows)

| # | Mark | Frames | Approved shows | Built shows | Checked in code today |
|---|---|---|---|---|---|
| A1 | NEW | dlg-light, dlg-dark, dlg-mobile, dlg-missing | Help text under the reason field ends: "The idea's owner is told." | The pictures show the same text as approved. The app today says: "Chorus may notify the idea's owner that the set can start." | `taskSets.allow.note` was changed by `9cf36aa59` (#351, 2026-12-30), after the pictures. The approved text is no longer the app text. |
| A2 | NEW | every frame with a set card: idea-*, task-*, kan-* | "Set n" label: corner radius 4 | Label looks like a pill: radius about 8 (seen at 2x zoom in `tiles/zoom-idea-label.png`) | `SetLabel` in `set-parts.tsx` has class `rounded` (8 px with the theme's `--radius: 0.5rem`). The proposal page uses `rounded-sm` (4 px) since `56c608d62` and matches. |
| A3 | NEW | idea-light, idea-dark, idea-mobile, idea-viewonly, dlg-*, task-light, task-dark, task-mobile, task-refused, task-viewonly, kan-* | Status of a task in the list of what a set waits for ("In Progress", "Assigned", "Open"): rectangle with radius 6 | Full pill | `TaskRow` uses `Badge` (`rounded-full`) with `text-[10px]`. Colors are equal in both themes. |
| A4 | NEW | dlg-mobile | Title and first paragraph left-aligned | Title and first paragraph centered | `DialogHeader` has `text-center sm:text-left`. |
| A5 | NEW | kan-mobile | First paragraph left-aligned | First paragraph centered | same class |
| A6 | NEW | kan-mobile | Task title in the row shown whole ("Raise csv-kit to version 2.0") | Cut with "…" ("Raise csv-kit to version …") | `TaskRow` title has `truncate`; the built font is wider. |
| A7 | NEW | task-mobile | Link "See the sets on the idea" and button "Move to another set" on one row | Button on its own row under the link | Row is `flex flex-wrap`; the approved frame also allows wrapping. The built font is wider, so this can come from the font alone. |
| A8 | NEW | task-menu | Menu label 11 px, items 12 px; current set in medium weight; only the current row has a fill | Text looks larger; current row regular weight; the "Set 1" row (can't be chosen) has a fill too | Label `text-xs` (12 px), items `text-[13px]`, current row `bg-secondary` without a weight. The fill on "Set 1" is the keyboard focus of the capture (README: menu opened with the keyboard). |
| A9 | NEW (numbers only) | dlg-* | Dialog corner radius 10 | Not visible by eye | `DialogContent` has `rounded-lg` (8 px). |
| A10 | NEW (state) | idea-closedpr | Third card: "GitHub · Dec 23, 2026, 8:15 AM" and a warning "GitHub didn't answer in time. Chorus tries again in a few minutes." | Card read from GitHub without a problem: "GitHub · 5 h ago", no warning. Cards in another order (csv-cli, csv-kit-docs, csv-kit; approved: csv-kit, csv-kit-docs, csv-cli). | The warning text exists (`branches.problems.timeout`). The date is written in full only when older than a day. Order is the order in which the records were made (`createdAt`), so the order is sample data. No built picture shows a card with a problem. |
| A11 | NEW (scope of the picture) | idea-canstart, idea-allowed, idea-viewonly, idea-closedpr | Set 3 left out; a dashed box "State: …" says so | Set 3 is shown; no box | The boxes are notes on the drawing, not part of the app. |
| A12 | NEW (sample data) | several | "3 h ago"; allowed on "Dec 23, 2026, 10:12 AM" with the reason about the release candidate; refusal names "Limit the size of an export"; PR #14, #52 | "4 h ago"; "Dec 28, 2026, 12:43 AM" with another reason; refusal names "Export dialog"; PR #21 and another branch name in idea-closedpr; dialog-filled shows "1 PR and 1 branch without a PR" | Same message keys and the same date form (`dateStyle: medium, timeStyle: short`). |
| A13 | K2 | idea-closedpr | Set 1 "Done", "3 of 3 tasks done" | Set 1 "In progress", "3 of 3 tasks done" | Seen again in `ev/flow/07-no-connection-waiting.png`: Set 1 "In progress" with "1 of 1 task done". |
| A14 | K1 | prop-light, prop-dark, prop-mobile | "Cards / DAG" switch at the right end of the "Task Drafts" title row | Switch on its own row under the title | Header code unchanged since the pictures. The rest of the card (set label, title, count, "Reason:", "Waits for set 1", "Waits for sets 1 and 2", task cards) matches in all three. |

No other difference in the sets: structure, texts, icons, state colors (Waiting, Can start, In progress, Done), PR cards ("Open", "Closed", "No PR yet", "Reported by …", "Closed without merging. Set n keeps waiting until a PR that replaces it is merged."), the allowed card, the refusal box, the dialogs' buttons and the Kanban dialog texts are equal in the pairs I looked at.

## Class B: other parts of the same screens (8 rows)

| # | Frames | Approved shows | Built shows |
|---|---|---|---|
| B1 | idea-light, idea-dark, idea-mobile | Timeline: four fixed rows with a second line ("Dec 18, 2026, 9:02 AM", "Resolved (4 questions)", "Approved", "2 of 9 done") | Rows that open and close: "Idea Created  Dana Reyes", "Elaboration  Resolved (0 questions)", "Proposal  Approved", "Tasks" open with a bar "2/9 completed" and a list of task names "+4 more" (`idea-waiting-panel-light`) |
| B2 | idea-light, idea-dark, idea-mobile | No such sections | "Lineage" ("No parent") and "References" ("+ Add reference") between the timeline and Sets |
| B3 | idea-light, idea-dark, idea-mobile | Feature branch card without that line | Extra line "Agents don't follow this option yet. For now it only records the choice." The text is not in `en.json` today (removed by `b356c7fb3`, #376). |
| B4 | idea-light, idea-dark, idea-mobile | Branches and PRs: warning inside the repository card, "GitHub can't read this repository. The status below may be out of date."; PR row with a "Current" mark | Warning as a bar above the repository card, "GitHub is not connected. The status below may be out of date." (`branches.problems.not_connected`); no "Current" mark in the shot. The approved warning text is not in `en.json`. |
| B5 | idea-light, idea-dark, idea-mobile | Header date "Dec 18, 2026, 9:02 AM" | Header date "2026-12-29 17:23" (`ev/flow/02b-closed-pr-comment.png`; the set-screens shots start below the header) |
| B6 | task-light, task-dark, task-mobile, task-* | Assignee card: robot icon, "Assigned 1h ago". Frame ends after the Set section. | Assignee card: pixel avatar, "Agent • 2026-12-28 01:18"; a "Mark as blocked" button under it; after the Set section: SOURCE, DEPENDENCIES ("BLOCKED BY THIS", "+ Add Dependency"), REFERENCES, BRANCHES AND PRS (`task-waiting-panel-light`). The code has tabs "Overview / Activity" above; the built shot starts below them, the approved frame has none. |
| B7 | kan-both | "Blocking Tasks" row: robot icon before "Lisa" | Pixel avatar before "Lisa" |
| B8 | prop-light, prop-dark, prop-mobile (whole page, built from `ev/flow/01-proposal-with-sets.png`, read at reduced size) | Status "Pending"; "Created Dec 22, 2026, 9:40 AM · Bob"; "Actions" with a chevron; grey bars for Description, Document Drafts and References; Details with Status and Input Type "Idea"; plain Source Ideas row | Status "Pending Review"; "Created 2026-12-29 17:23" and an avatar with the name; "Actions" with three dots; a "Designs" card; Details with Status, Input Type "Ideas", Creator Type, Created, Updated; Source Ideas as a tinted link; an "Awaiting your review" box; a line of links above the title |

## Class C: shell, font, theme colors (5 rows)

| # | Frames | Approved | Built |
|---|---|---|---|
| C1 | all | IBM Plex Sans | System sans. Lines that are medium weight in the approved frame and in the code (`font-medium`: "Waits for …:", "This task can't start yet. …", set titles, "… let this set start") look regular; dialog titles look bolder. |
| C2 | dlg-mobile | "Cancel" white with a border | "Cancel" with a light tint |
| C3 | dlg-dark, dlg-mobile, task-refused, kan-* | No focus ring | Focus ring on the empty field, on "Move to another set", on "Close" (state of the capture) |
| C4 | dlg-*, kan-* | Dialog on a dimmed page | Dialog alone (scope of the capture) |
| C5 | prop-dark | Card fill #29231F | Card fill #292623 (sampled in `ev/prop/compare-dark.png`). Light: #FFFFFF in both. |

## Frames without an exact built picture

- idea-closedpr: the card "GitHub didn't answer in time" (A10). The built picture shows the closed PR and the branch without a PR, both as approved.
- dlg-dark: the built dark dialog has an empty reason field. A filled dialog exists only in Light, with other sample data.
- dlg-mobile: the built phone dialog has an empty reason field.

## Texts of the approved frames against `messages/en.json` (origin/demark/main)

Every class A text of the 26 frames was matched against the message file (`texts.py`, then by hand for texts with values).

| Approved text | Key | App text today |
|---|---|---|
| "Chorus records who allowed it, when and why, and shows this on the idea's page. The idea's owner is told." | `taskSets.allow.note` | "Chorus records who allowed it, when and why, and shows this on the idea's page. Chorus may notify the idea's owner that the set can start." |
| "GitHub can't read this repository. The status below may be out of date." (class B, Branches and PRs) | none | Nearest: `branches.problems.not_connected` "{host} is not connected. The status below may be out of date."; `branches.problems.no_access` "{host} can't find this PR. Its number may be wrong, or the token can't read this repository." |

All other class A texts are equal to the message file, among them: `taskSets.title`, `label`, `reason`, `state.*`, `tasksDone`, `waitsFor` with `count.*`, `earlierFinished`, `allowedBy`, `letStart`, `closedWithoutMerging`, all other `allow.*`, `task.*` (with `refused.dependent`), `blocked.*`, `proposals.sets.waitsFor` and `taskCount`, `branches.problems.timeout`, `branches.reportedBy`, `branches.hoursAgo`, `branches.noPullRequest`.

## Code changes after the pictures

Files checked: `src/components/task-sets/*`, `src/components/branches/*`, the Kanban dialog, the task panel, the proposal page set group and editor, `globals.css`, `badge.tsx`, `dialog.tsx`, `dropdown-menu.tsx`, `task-status-style.ts`, `messages/en.json`.

| Commit | PR | Visible change on these screens |
|---|---|---|
| `9cf36aa59` (2026-12-30) | #351 | Help text of the "Let this set start" dialog (A1). |
| `a95a23883` (2026-12-31) | #353 | Branches and PRs on the idea: records grouped under "Set n + title" or "Other PRs"; review states ("Draft", "In review", "Ready to merge", "Not finished", …) and "Final review passed" lines. Class B. No change to the Sets section: the set label only moved into a shared part with the same classes. |
| `b356c7fb3` (2027-01-01) | #376 | The line "Agents don't follow this option yet…" in the Feature branch card is gone (B3). |
| `40f575b48`, `d300ff92b` (branch, 2026-12-29) | in #286 | No visible change: the sections read again once after many live events. |
| `0bc9104a7` #362, `469cdbd69` #344, `00e7d6e0c` #366 | | Touch the task panel or shared parts; no change to the set parts in their diffs. I did not look at screens of these. |

Between the picture build and today the classes of `set-parts.tsx`, `sets-section.tsx`, `task-set-section.tsx`, `allow-set-dialog.tsx`, the proposal page set group and the theme colors are unchanged (diff read).

## Not checked

- No screen of today's `origin/demark/main` was opened: no build and no server, as told. Statements about today rest on the code and the message file.
- Dark colors of the set parts were compared by the classes and the exported fills (equal), not sampled pixel by pixel, except C5.
- Step 6 (which frames of the official documents show these screens) was left to the parent.

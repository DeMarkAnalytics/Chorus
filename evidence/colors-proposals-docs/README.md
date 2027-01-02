# Colors in Proposals and Documents: pictures from the running app

Not for merge. These pictures belong to the task "New colors in Proposals and Documents" (04d6c555).

They are from a production build (`next build`, `next start`) with made-up data (`scripts/seed.mjs`), taken with
headless Chrome at 2x and reduced to half. All pictures were taken again after the fix of the tag corners, from a
build of the source of the fix commit `7cabba6ee` ("fix(brand): give the type tag a corner radius of 4 px"). Each
screen is in light and dark. The theme is changed on the open page, through the class on `<html>`, without a reload. The page text
is in Geist, as the app loads it (`document.fonts`: Geist and Geist Mono loaded).

| Screen | Light | Dark |
|---|---|---|
| Proposal board | `board-light.png` | `board-dark.png` |
| Proposal board on a phone (390 px): the filter row | `board-phone-light.png` | `board-phone-dark.png` |
| Proposal board, no proposals | `board-empty-light.png` | `board-empty-dark.png` |
| Documents list, one document of each of the nine types | `documents-light.png` | `documents-dark.png` |
| Documents list, the filter "Tech Design" chosen | `documents-filter-light.png` | `documents-filter-dark.png` |
| Documents list on a phone | `documents-phone-light.png` | `documents-phone-dark.png` |
| Documents list, no documents | `documents-empty-light.png` | `documents-empty-dark.png` |
| Page of a document (Tech Design) | `document-page-light.png` | `document-page-dark.png` |
| Head of a document page (ADR) | `document-page-adr-light.png` | `document-page-adr-dark.png` |
| Window "Create Document" | `document-new-dialog-light.png` | `document-new-dialog-dark.png` |
| Draft proposal, everything filled in: check list passed, document and task drafts, repositories, the four types of references | `proposal-draft-light.png` | `proposal-draft-dark.png` |
| Draft proposal: the task graph of the editor | `proposal-draft-graph-light.png` | `proposal-draft-graph-dark.png` |
| Draft proposal: panel of a task draft, with Required and Optional | `proposal-draft-task-panel-light.png` | `proposal-draft-task-panel-dark.png` |
| Draft proposal: the same panel while editing | `proposal-draft-task-edit-light.png` | `proposal-draft-task-edit-dark.png` |
| Draft proposal: Actions menu, pointer on Delete | `proposal-draft-menu-light.png` | `proposal-draft-menu-dark.png` |
| Draft proposal: "Delete Proposal" | `proposal-delete-dialog-light.png` | `proposal-delete-dialog-dark.png` |
| Draft proposal: "Submit for Review" | `proposal-submit-dialog-light.png` | `proposal-submit-dialog-dark.png` |
| Draft proposal with gaps, sent back: check list with errors, warnings and hints, review note, "Rejection Reason" | `proposal-draft-gaps-light.png` | `proposal-draft-gaps-dark.png` |
| Pending proposal | `proposal-pending-light.png` | `proposal-pending-dark.png` |
| Pending proposal: Actions menu, pointer on Reject | `proposal-pending-menu-light.png` | `proposal-pending-menu-dark.png` |
| Pending proposal: "Approve Proposal" | `proposal-approve-dialog-light.png` | `proposal-approve-dialog-dark.png` |
| Pending proposal: "Reject Proposal" | `proposal-reject-dialog-light.png` | `proposal-reject-dialog-dark.png` |
| Pending proposal: "Close Proposal" | `proposal-close-dialog-light.png` | `proposal-close-dialog-dark.png` |
| Approved proposal, with the review note | `proposal-approved-light.png` | `proposal-approved-dark.png` |
| Approved proposal: "Revoke Approval" | `proposal-revoke-dialog-light.png` | `proposal-revoke-dialog-dark.png` |
| Closed proposal | `proposal-closed-light.png` | `proposal-closed-dark.png` |
| Discussion of a proposal: the count on the button and in the head | `proposal-discussion-light.png` | `proposal-discussion-dark.png` |
| Form of a new proposal, one idea chosen | `proposal-new-form-light.png` | `proposal-new-form-dark.png` |
| The same form, sent without a title: the error box | `proposal-new-form-error-light.png` | `proposal-new-form-error-dark.png` |
| Proposal panel of an idea (approved): one row for each task status | `idea-panel-proposal-light.png` | `idea-panel-proposal-dark.png` |
| Proposal panel: the small task graph | `idea-panel-proposal-graph-light.png` | `idea-panel-proposal-graph-dark.png` |
| The small task graph, nearer | `idea-panel-proposal-graph-close-light.png` | `idea-panel-proposal-graph-close-dark.png` |
| Proposal panel of an idea (draft): rows without a task | `idea-panel-proposal-draft-light.png` | `idea-panel-proposal-draft-dark.png` |
| The same panel, one row open: the mark "Required" on two criteria, none on the optional one | `idea-panel-proposal-draft-criteria-light.png` | `idea-panel-proposal-draft-criteria-dark.png` |
| Task board: the proposal filter with one proposal chosen | `tasks-proposal-filter-light.png` | `tasks-proposal-filter-dark.png` |

## Against the approved pictures

Two screens of this area have an approved picture: the proposal board and the documents list, each in light and
dark. The made-up data has the same titles, so the pictures can be laid side by side.

- **Documents list:** the nine filter tabs in the same order, the same icon on the tile and in the tag of each type,
  gray tags with square corners, the chosen tab on the main color.
- **Proposal board:** status pills with an outline, gray content tags with square corners, the count and the button
  on the main color.
- **Corner radius of the tags: 4 px, measured.** The first version of these pictures (commit `4d647cfef`) had 8 px,
  and this page said that the tags match. That was wrong: the task reviewer found it with a pixel reading. The
  section "Corner radius of the type tags" below has the values read from the page now.
- **Different, and not from this change:** the mark "Questions pending" on the card "Newsletter sign-up in the
  footer" is still orange. The approved picture shows it as a yellow pill with an outline. Its file,
  `src/components/questions-pending-badge.tsx`, is shared with other screens and is still on the "not done yet" list.
- **Different, and not a color:** the app sorts the cards of a column by date, newest first, and shows a picture of
  the author where the approved picture has an icon. The side bar is the one of the current base branch.

## What the scripts read from the page

`scripts/shots.mjs` prints these next to the pictures.

**Contrast of the text.** For each picture, in each theme: every element with text of its own in the main part of
the page (or in the open window, menu or panel), its computed color against the nearest filled background behind
it, with see-through layers mixed in. Text under 24 px needs 4.5, larger text 3. "Texts" is the number of elements
read.

| Picture | Texts | Lowest, light | Lowest, dark | Under the limit, light / dark |
|---|---|---|---|---|
| `board` | 51 | 3.46 | 5.52 | 1 / 0 |
| `board-phone` | 53 | 3.46 | 5.45 | 1 / 0 |
| `board-empty` | 12 | 5.4 | 6.18 | 0 / 0 |
| `documents` | 58 | 5.4 | 6.18 | 0 / 0 |
| `documents-filter` | 18 | 5.4 | 6.18 | 0 / 0 |
| `documents-phone` | 58 | 5.4 | 6.18 | 0 / 0 |
| `documents-empty` | 7 | 5.82 | 7.47 | 0 / 0 |
| `document-page` | 61 | 4.18 | 5.55 | 3 / 0 |
| `document-page-adr` | 28 | 5.4 | 5.55 | 0 / 0 |
| `document-new-dialog` | 8 | 5.82 | 8.35 | 0 / 0 |
| `proposal-draft` | 103 | 5.02 | 4.87 | 0 / 0 |
| `proposal-draft-graph` | 84 | 5.02 | 4.87 | 0 / 0 |
| `proposal-draft-task-panel` | 17 | 5.02 | 5.5 | 0 / 0 |
| `proposal-draft-task-edit` | 17 | 5.82 | 6.75 | 0 / 0 |
| `proposal-draft-menu` | 2 | 5.54 | 5.32 | 0 / 0 |
| `proposal-delete-dialog` | 4 | 5.62 | 5.55 | 0 / 0 |
| `proposal-submit-dialog` | 4 | 5.82 | 7.41 | 0 / 0 |
| `proposal-draft-gaps` | 85 | 4.89 | 5.5 | 0 / 0 |
| `proposal-pending` | 64 | 4.95 | 5.35 | 0 / 0 |
| `proposal-pending-menu` | 4 | 5.54 | 4.87 | 0 / 0 |
| `proposal-approve-dialog` | 21 | 5.59 | 7.25 | 0 / 0 |
| `proposal-reject-dialog` | 4 | 5.82 | 7.41 | 0 / 0 |
| `proposal-close-dialog` | 4 | 5.82 | 7.41 | 0 / 0 |
| `proposal-approved` | 83 | 5.02 | 5.5 | 0 / 0 |
| `proposal-revoke-dialog` | 19 | 4.89 | 5.5 | 0 / 0 |
| `proposal-closed` | 55 | 5.04 | 5.52 | 0 / 0 |
| `proposal-discussion` | 16 | 2.02 | 6.18 | 1 / 0 |
| `proposal-new-form` | 11 | 6.37 | 7.47 | 0 / 0 |
| `proposal-new-form-error` | 12 | 5.02 | 5.5 | 0 / 0 |
| `idea-panel-proposal` | 30 | 4.03 | 5.51 | 1 / 0 |
| `idea-panel-proposal-graph` | 38 | 4.03 | 5.51 | 1 / 0 |
| `idea-panel-proposal-graph-close` | 38 | 4.03 | 5.51 | 1 / 0 |
| `idea-panel-proposal-draft` | 33 | 4.03 | 6.18 | 1 / 0 |
| `idea-panel-proposal-draft-criteria` | 40 | 4.03 | 6.18 | 1 / 0 |
| `tasks-proposal-filter` | 6 | 14.06 | 9.91 | 0 / 0 |

The texts under the limit, all in light, and the file each one comes from. None is in a file of this task:

| Text | Contrast | File |
|---|---|---|
| "Questions pending" on a proposal card | 3.46 | `src/components/questions-pending-badge.tsx` |
| "Agent" next to the name of a comment's author | 2.02 | `src/components/unified-comments.tsx` |
| `export`, `const`, `=` in the colored code of a document | 4.18 | the colors of the code library, an exception of the color test |
| The count "3" on the tab "Tasks" of the idea panel | 4.03 | `src/app/(dashboard)/projects/[uuid]/dashboard/panels/idea-detail-panel.tsx` |
| The state "Planning" in the head of the idea panel | 4.03 | the same file |

What this reading leaves out:

- Text in an element that is faded as a whole, one or two per window in six of the pictures. `scripts/faded.mjs`
  lists them for three windows: the hidden word "Close" of a window's close cross, and a button that cannot be
  pressed yet ("Reject" before a reason is typed). The same red button is read where it can be pressed, in
  "Delete Proposal" and "Revoke Approval".
- The page behind an open window, menu or panel.
- The chip of the chosen proposal next to the proposal filter, which is outside the open list. Main color on
  `secondary` is 10.47 in light and 6.16 in dark by the values of the color list.

**Text that the page cuts with "…".** The pictures show it in these places. The rules that cut it were there before
this change, and this change does not touch them:

- The description on a proposal card has two lines at most (the approved board picture shows the same).
- Two titles of references in the side column of the proposal page ("Category pages: first sketch" and "What
  readers expect from a product blog").
- The titles in the list of the proposal filter, and the text in the fields of a criterion while a task draft is
  edited (a field scrolls).
- On a phone, the button "Create Proposal" runs out of the window at 390 px: the head of the page does not wrap.

**Corner radius of the type tags.** `scripts/rad.mjs` reads the computed `border-radius` of every type tag on four
screens, in both themes. A type tag is an element with the classes of `src/lib/type-tag.ts`.

| Screen | Tags | Computed radius, light and dark | Height |
|---|---|---|---|
| Proposal board | 8 (Task Breakdown, Document + Tasks, New Document, Document Update) | 4 px on all four corners | 20 px |
| Documents list | 9 (one per type) | 4 px on all four corners | 22.5 px |
| Page of a document | 1 (Tech Design) | 4 px on all four corners | 22 px |
| Draft proposal, references | 4 (Docs, Repository, Issue / PR, Paper / Blog) | 4 px on all four corners | 19 px |

`scripts/radpx.py` reads the top-left corner of the first tag from a 2x picture: for each pixel row from the top of
the tag, how far to the right the fill of the tag starts. Proposal board, light, the same tag and the same place:

| Build | Offsets per pixel row |
|---|---|
| `4d647cfef` (class `rounded`, 8 px) | –, 12, 9, 7, 6, 4, 3, 2, 2, 1, 1, 0 |
| the fix (class `rounded-sm`, 4 px) | –, 6, 3, 1, 1, 0 |

The first row has no pixel of the full fill color in either build. The reading counts only pixels close to the
fill color, so it starts a little later than a reading that also counts the soft edge.

The chip with the version of a document ("v1") on the page of a document is not a type tag. It is older than
this change, has the class `rounded`, and its radius is 8 px. This change does not touch it.

**The mark "Required" on the proposal panel.** Two marks on the open row, each an outline badge: text
`rgb(20, 33, 31)` (`foreground`), outline 1 px `rgb(220, 229, 226)` (`border`), no fill (light).

**Task graphs.** Editor: 5 nodes, 5 lines. Proposal panel: 6 nodes, 5 lines. The line between two tasks has the
computed `stroke` `rgb(94, 112, 0)` in light, which is `kind-task`.

## To take them again

A PostgreSQL database with the migrations applied, its address and `DEFAULT_USER` / `DEFAULT_PASSWORD` in the
`.env` of the checkout, then: `scripts/start.sh`, `node scripts/login.mjs`, `node scripts/seed.mjs`,
`node scripts/shots.mjs all`, and for the corners `node scripts/rad.mjs` and then `python3 scripts/radpx.py`. The form of a new proposal lists the ideas of the signed-in person: the note at
the end of `scripts/seed.mjs` says which two ideas to give to that person. The paths at the top of
`scripts/lib.mjs` and `scripts/start.sh` are those of the machine they ran on.

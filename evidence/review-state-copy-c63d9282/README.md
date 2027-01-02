# Review state of a shared PR: the approved frames copied into the official design (task c63d9282)

Not for merge. This branch only holds the evidence for the Chorus task `c63d9282` "Copy the approved review state screens into the official design" (proposal `76c945cd` "Review and approve work that shares one PR", built in Chorus#353).

**Result: all 34 approved frames are in the official document of their area, as one new block under a note at the end of the page. Each copy equals its approved frame in every pixel when the approved frame is drawn with the UI Kit's values of today for the linked colors. No older frame was changed, moved or replaced.**

| Document | Revision before | Revision now | Named version | Frames | Layers added | Layers removed | File now (SHA-256) |
|---|---|---|---|---|---|---|---|
| Ideas (`2c5f6d1a`) | `6a6cbe59`, version "Note that agents don't follow the option removed (task 130dd85b), 2027-01-02" (`d9f3a0ee`) | `0349f0b7`, document version 31 | "Review state of a shared PR copied from the approved draft (task c63d9282), 2027-01-02" (`748ffc4c-0b53-48eb-872d-c20fab14910a`) | 25 | 4843 | 0 | `06946346221fb03d…` |
| Tasks (`928f6e13`) | `4c0f8e77`, version "Review badges and warnings copied from the approved draft (task 863f4a2a), 2027-01-02" (`ef6ec738`) | `b526ee8e`, document version 35 | "Review state of a shared PR copied from the approved draft (task c63d9282), 2027-01-02" (`f25bfa1a-d377-46f6-b565-b2502f025c3f`) | 5 | 420 | 0 | `5c93bfc8ffa5e6d1…` |
| Settings and Admin (`21b5deca`) | `0dd3a27f`, version "Main screens in the new look copied from the approved draft (task 0f7659a1), 2027-01-01" (`8a3a2efd`) | `4a32985c`, document version 26 | "Review state of a shared PR copied from the approved draft (task c63d9282), 2027-01-02" (`f9741e03-19c3-4eb2-9140-b3177ace786d`) | 4 | 358 | 0 | `1d2cfcc61487836a…` |

Source of every copy: "Draft: Review and approve work that shares one PR" (`c5e4a37a`) at revision `a6147f7d`. The draft file was only read.

Everything on this page is drawn or read from the saved files of these revisions, by one headless renderer at 2x, without an editor. The one exception is the reopen check at the end.

## The 34 frames: approved frame and official frame

Each pair picture shows the approved draft frame on the left (with the colors it was approved with) and the copied frame on the right.

- **Draft layer**: the layer of the approved frame in the draft file.
- **Layers**: layers of the copied frame. Every layer was compared with the draft's layer at the same place: no stored look or layout property differs, besides the place of the frame on the page.
- **Linked colors**: fills and strokes that the draft linked to a color setting. They are linked to the setting with the new name (`app-…`) in the document and show the kit's value of today. This is the only allowed difference from the approved pictures (assigner's start note on the task, 2027-01-02).
- **Typed colors equal to the draft**: colors that the draft typed in. Each has the approved value.
- **Picture against the control**: the copied frame against the approved frame drawn once more with the kit's values put in for the linked colors. Equal means that nothing but the linked colors differs from the approved frame.
- **Official and built**: the official frame on the left, the built screen on the right (see "The built screens" below).

### Ideas

| Frame | Draft layer | Layer | Place (x, y) | Size | Layers | Linked colors | Typed colors equal to the draft | Picture against the control | Approved and copy | Official and built |
|---|---|---|---|---|---|---|---|---|---|---|
| Idea page · Review state · Work in progress · Light | `1950742186:154` | `123946432:23` | 0, 27603 | 480 × 2346 | 487 | 172 | 112 | equal in every pixel | [picture](ideas/pair-wip-light.png) | [picture](ideas/built-wip-light.webp) |
| Idea page · Review state · Work in progress · Dark | `1950742186:641` | `123946432:510` | 560, 27603 | 480 × 2346 | 487 | 172 | 112 | equal in every pixel | [picture](ideas/pair-wip-dark.png) | [picture](ideas/built-wip-dark.webp) |
| Idea page · Review state · Work in progress · Mobile | `1950742186:1128` | `123946432:997` | 1120, 27603 | 390 × 2430 | 486 | 172 | 112 | equal in every pixel | [picture](ideas/pair-wip-mobile.png) | [picture](ideas/built-wip-mobile.webp) |
| Idea page · Done, PR not merged yet · Light | `1950742186:1615` | `123946432:1483` | 1590, 27603 | 480 × 2432 | 520 | 172 | 116 | equal in every pixel | [picture](ideas/pair-done-light.png) | [picture](ideas/built-done-light.webp) |
| Idea page · Done, PR not merged yet · Dark | `1950742186:2135` | `123946432:2003` | 2150, 27603 | 480 × 2432 | 520 | 172 | 116 | equal in every pixel | [picture](ideas/pair-done-dark.png) | [picture](ideas/built-done-dark.webp) |
| Idea page · Done, PR not merged yet · Mobile | `1950742186:2655` | `123946432:2523` | 2710, 27603 | 390 × 2521 | 519 | 172 | 116 | equal in every pixel | [picture](ideas/pair-done-mobile.png) | [picture](ideas/built-done-mobile.webp) |
| Branches and PRs · All eight states (overview) | `1950742186:3175` | `123946432:3042` | 0, 30403 | 480 × 585 | 83 | 17 | 35 | equal in every pixel | [picture](ideas/pair-states-light.png) | no built picture: an overview, not a screen |
| Branches and PRs · Draft, with what is missing | `1950742186:18` | `123946432:3127` | 560, 30403 | 480 × 563 | 136 | 52 | 19 | equal in every pixel | [picture](ideas/pair-s-draft-missing.png) | [picture](ideas/built-s-draft-missing.webp) |
| Branches and PRs · Not checked yet, next to No PR yet | `1950742186:3258` | `123946432:3263` | 1120, 30403 | 480 × 451 | 104 | 40 | 15 | equal in every pixel | [picture](ideas/pair-s-unknown.png) | [picture](ideas/built-s-unknown.webp) |
| Branches and PRs · Draft with commits after the final review | `1950742186:3362` | `123946432:3367` | 1680, 30403 | 480 × 418 | 87 | 31 | 15 | equal in every pixel | [picture](ideas/pair-s-draft-newcommits.png) | [picture](ideas/built-s-draft-newcommits.webp) |
| Branches and PRs · Draft that can leave draft | `1950742186:3449` | `123946432:3454` | 2240, 30403 | 480 × 665 | 151 | 47 | 31 | equal in every pixel | [picture](ideas/pair-s-draft-canleave.png) | [picture](ideas/built-s-draft-canleave.webp) |
| Branches and PRs · Not finished | `1950742186:3600` | `123946432:3605` | 2800, 30403 | 480 × 415 | 86 | 34 | 11 | equal in every pixel | [picture](ideas/pair-s-not-finished.png) | [picture](ideas/built-s-not-finished.webp) |
| Branches and PRs · New commits not reviewed yet | `1950742186:3686` | `123946432:3691` | 3360, 30403 | 480 × 373 | 77 | 27 | 14 | equal in every pixel | [picture](ideas/pair-s-new-commits.png) | [picture](ideas/built-s-new-commits.webp) |
| Branches and PRs · In review | `1950742186:3763` | `123946432:3768` | 3920, 30403 | 480 × 397 | 83 | 29 | 14 | equal in every pixel | [picture](ideas/pair-s-in-review.png) | [picture](ideas/built-s-in-review.webp) |
| Branches and PRs · Ready to merge | `1950742186:3846` | `123946432:3851` | 4480, 30403 | 480 × 373 | 77 | 27 | 14 | equal in every pixel | [picture](ideas/pair-s-ready.png) | [picture](ideas/built-s-ready.webp) |
| Branches and PRs · Merged and Closed | `1950742186:3923` | `123946432:3928` | 5040, 30403 | 480 × 493 | 117 | 40 | 19 | equal in every pixel | [picture](ideas/pair-s-merged-closed.png) | [picture](ideas/built-s-merged-closed.webp) |
| Branches and PRs · Size warning | `1950742186:4040` | `123946432:4045` | 5600, 30403 | 480 × 440 | 95 | 34 | 15 | equal in every pixel | [picture](ideas/pair-s-size.png) | [picture](ideas/built-s-size.webp) |
| Branches and PRs · State reported by an agent | `1950742186:4135` | `123946432:4140` | 6160, 30403 | 480 × 460 | 92 | 31 | 16 | equal in every pixel | [picture](ideas/pair-s-reported.png) | [picture](ideas/built-s-reported.webp) |
| Branches and PRs · Nobody is assigned to the idea | `1950742186:4227` | `123946432:4232` | 6720, 30403 | 480 × 442 | 88 | 32 | 17 | equal in every pixel | [picture](ideas/pair-s-nobody.png) | [picture](ideas/built-s-nobody.webp) |
| Branches and PRs · A PR outside the shared branch | `1950742186:4315` | `123946432:4320` | 7280, 30403 | 480 × 584 | 135 | 44 | 24 | equal in every pixel | [picture](ideas/pair-s-outside.png) | [picture](ideas/built-s-outside.webp) |
| Branches and PRs · Other PRs | `1950742186:10866` | `123946432:4455` | 7840, 30403 | 480 × 708 | 154 | 50 | 28 | equal in every pixel | [picture](ideas/pair-s-other-prs.png) | [picture](ideas/built-s-other-prs.webp) |
| Branches and PRs · All eight states (overview) · Dark | `1950742186:13916` | `123946432:4609` | 8400, 30403 | 480 × 585 | 83 | 17 | 35 | equal in every pixel | [picture](ideas/pair-states-dark.png) | no built picture: an overview, not a screen |
| Idea list · PR not merged yet · Light | `1950742186:4450` | `123946432:4692` | 0, 31403 | 880 × 286 | 57 | 18 | 20 | equal in every pixel | [picture](ideas/pair-list-light.png) | [picture](ideas/built-list-light.webp) |
| Idea list · PR not merged yet · Dark | `1950742186:4507` | `123946432:4749` | 960, 31403 | 880 × 286 | 57 | 18 | 20 | equal in every pixel | [picture](ideas/pair-list-dark.png) | [picture](ideas/built-list-dark.webp) |
| Idea list · PR not merged yet · Mobile | `1950742186:4564` | `123946432:4806` | 1920, 31403 | 390 × 294 | 60 | 18 | 20 | equal in every pixel | [picture](ideas/pair-list-mobile.png) | [picture](ideas/built-list-mobile.webp) |

Note above the block: `123946432:21` "NOTE Review state of a shared PR on the idea panel and in the idea list (proposal 76c945cd, Chorus#353)", at 0, 27056, 1440 × 347 ([picture](ideas/note.png)). The page [before](ideas/page-before.png) and [after](ideas/page-after.png), at 12 % of the size.

25 frames, 4841 layers, 1638 linked colors, 1066 typed colors equal to the draft.

### Tasks

| Frame | Draft layer | Layer | Place (x, y) | Size | Layers | Linked colors | Typed colors equal to the draft | Picture against the control | Approved and copy | Official and built |
|---|---|---|---|---|---|---|---|---|---|---|
| Task panel · State of its PR · Light | `1950742186:4624` | `812128311:23` | 0, 27481 | 480 × 643 | 94 | 31 | 31 | equal in every pixel | [picture](tasks/pair-task-light.png) | [picture](tasks/built-task-light.webp) |
| Task panel · State of its PR · Dark | `1950742186:4718` | `812128311:117` | 560, 27481 | 480 × 643 | 94 | 31 | 31 | equal in every pixel | [picture](tasks/pair-task-dark.png) | [picture](tasks/built-task-dark.webp) |
| Task panel · State of its PR · Mobile | `1950742186:4812` | `812128311:211` | 1120, 27481 | 390 × 661 | 94 | 31 | 31 | equal in every pixel | [picture](tasks/pair-task-mobile.png) | [picture](tasks/built-task-mobile.webp) |
| Task panel · State of its PR · Two repositories | `1950742186:4906` | `812128311:305` | 1590, 27481 | 480 × 391 | 82 | 29 | 17 | equal in every pixel | [picture](tasks/pair-task-two.png) | [picture](tasks/built-task-two.webp) |
| Task panel · A PR outside the shared branch | `1950742186:4988` | `812128311:387` | 2150, 27481 | 480 × 284 | 54 | 16 | 13 | equal in every pixel | [picture](tasks/pair-task-outside.png) | [picture](tasks/built-task-outside.webp) |

Note above the block: `812128311:21` "NOTE Review state of a shared PR on the task panel (proposal 76c945cd, Chorus#353)", at 0, 27039, 1440 × 242 ([picture](tasks/note.png)). The page [before](tasks/page-before.png) and [after](tasks/page-after.png), at 12 % of the size.

5 frames, 418 layers, 138 linked colors, 123 typed colors equal to the draft.

### Settings and Admin

| Frame | Draft layer | Layer | Place (x, y) | Size | Layers | Linked colors | Typed colors equal to the draft | Picture against the control | Approved and copy | Official and built |
|---|---|---|---|---|---|---|---|---|---|---|
| Settings · Notifications · Pull requests switch · Light | `1950742186:5042` | `1205467540:23` | 0, 13930 | 720 × 1101 | 112 | 46 | 20 | equal in every pixel | [picture](settings/pair-notif-light.png) | [picture](settings/built-notif-light.webp) |
| Settings · Notifications · Pull requests switch · Dark | `1950742186:5154` | `1205467540:135` | 800, 13930 | 720 × 1101 | 112 | 46 | 20 | equal in every pixel | [picture](settings/pair-notif-dark.png) | [picture](settings/built-notif-dark.webp) |
| Settings · Notifications · Pull requests switch · Mobile | `1950742186:5266` | `1205467540:247` | 1600, 13930 | 390 × 1069 | 112 | 46 | 20 | equal in every pixel | [picture](settings/pair-notif-mobile.png) | [picture](settings/built-notif-mobile.webp) |
| Settings · Notifications · Pull requests switch · Off | `1950742186:5378` | `1205467540:359` | 2070, 13930 | 480 × 190 | 20 | 7 | 5 | equal in every pixel | [picture](settings/pair-notif-off.png) | [picture](settings/built-notif-off.webp) |

Note above the block: `1205467540:21` "NOTE Switch “Pull requests” in the notification settings (proposal 76c945cd, Chorus#353)", at 0, 13572, 1440 × 158 ([picture](settings/note.png)). The page [before](settings/page-before.png) and [after](settings/page-after.png), at 12 % of the size.

4 frames, 356 layers, 145 linked colors, 65 typed colors equal to the draft.

## The built screens

The "Official and built" pictures show the official frame on the left and the built screen on the right. The built pictures are the builder's own: cut from the English sheets on the branch `evidence/ab42c31d-t3` at commit `6518b9957eebc5c38a3817ed478a0a55ec1e5133` (taken on a production build of `ef8a3c7b1`, the branch of Chorus#353). The built picture is not scaled to the frame, and the builder's machine drew a wider font than IBM Plex Sans.

The two frames "Branches and PRs · All eight states (overview)" (Light and Dark) have no built picture. They are overviews of the eight states, not screens. Each state has its own frame and its own built picture.

**The review state matches the built screens, except for these differences. The assigner ruled on 2027-01-02 that the pictures are copied unchanged and that the NOTE above each block says which side counts:**

| # | Frames | Official frame (as approved) | Built screen | Which side counts |
|---|---|---|---|---|
| 1 | Ideas: "State reported by an agent", "A PR outside the shared branch", "Other PRs", and the six idea panel frames. Tasks: "A PR outside the shared branch" | One line under the repository's name: "GitHub can't read this repository. The status below may be out of date." | No line under the repository's name. Under each PR: "GitHub can't find this PR. Its number may be wrong, or the token can't read this repository." | The app |
| 2 | Ideas: the three frames "Done, PR not merged yet" | Set 3 "Scheduled exports" is "Done" | "In progress": a set stays "In progress" until its PRs are merged | The app |
| 3 | Ideas: the three frames "Done, PR not merged yet" | Header: "Done", "PR not merged yet" and the date on one line. Phone: the two badges on one line, the date on the next | The date on a line of its own under the two badges. Phone: each badge and the date on a line of its own | The app |
| 4 | Tasks: "A PR outside the shared branch" | Only the task's own PR #15, without "Current" | Also the merged PR #14 of the shared branch above it, and "Current" on PR #15 | The app |

Everything else of the review state is the same on both sides: the eight state badges, the lines under them ("Missing before it can leave draft:", "Out of draft, but not finished. Missing:", "Nothing is missing. …", "Final review passed · …", "Waiting for GitHub to allow the merge."), the size warning, "Reported by … · time" with its hint, the notice "Nobody is assigned to this idea. …", "Other PRs", "PR not merged yet" on the idea panel and in the idea list, the PR block of the task panel, and the row "Pull requests" in the notification settings, on and off.

**Parts outside the review state are older than the app; the NOTEs say not to build from them.** They are, as seen in the built pictures:

- Idea panel: the button "⋯" (app: "Actions"); the date format; the timeline (app: rows with the detail on the same line, "5/9 completed", on the finished idea "Tasks" still open); "Lineage" and "References" between the timeline and "Sets" in the app; "Set 2" on the rows under "Waits for …" only in the frame; the count on the tab "Tasks" only in the app; the tint of the badge "Building".
- Task panel: the tabs "Overview" and "Activity" in the app; "High" (app: "High Priority"); the assignee line "Working • Started 2h ago" and the robot icon (app: "Agent" and a pixel avatar); "Mark as blocked", "Source", "Dependencies", "References" and the footer bar only in the app.
- Idea list: the frame shows the two groups and their rows; the built picture shows the page around them.
- Notification settings: the frame shows the card alone; the built picture shows the page.
- Every state cut-out has a dashed caption "State: …" at the top. It is the frame's caption, not a part of the screen.
- Phone frames show the panel alone; the built pictures have the app's top bar above it.
- Sample data differs in places ("3 min ago" for "2 min ago", the owner's name in the timeline).

One line of the feature branch card ("Agents don't follow this option yet. …") is in the built pictures and not in the frames. Chorus#376 removed it from the app after the pictures were taken, so the frames agree with the app of today here.

**Colors:** the linked colors of the official frames show the UI Kit's colors of today (teal primary, green-grey text). The app of today (the main branch at `447e2a7d9`) and the built pictures still have the older colors (terracotta primary, grey text), so links, switches and text tints differ in color between the two sides. Typed colors (surfaces, borders, badges) keep the approved values.

The "Official and built" sheets are saved as WebP, which is lossy, as the builder's sheets are. The lossless picture of each official frame is the right half of its "Approved and copy" picture.

## Nothing older was changed

Every top-level layer of the file before the copy was drawn from the file before and from the file after and compared in all four channels; its stored description was compared as text.

| Document | Top-level layers before | Picture equal | No picture in both files (hidden or empty) | Stored description equal | Different | Table |
|---|---|---|---|---|---|---|
| Ideas | 68 | 68 | 0 | 68 | 0 | [others-ideas.md](others-ideas.md) |
| Tasks | 93 | 93 | 0 | 93 | 0 | [others-tasks.md](others-tasks.md) |
| Settings and Admin | 33 | 33 | 0 | 33 | 0 | [others-settings.md](others-settings.md) |

The editor's stored record of every older layer, file before against file after (all pages):

- **Ideas**: layers in both files: 11583 older, 0 with the new prefix. No record difference. Document root: 179 fields and 2 -> 2 stored entries compared; differences: 0 on the root, 0 pages new, gone or changed.
- **Tasks**: layers in both files: 11702 older, 0 with the new prefix. Record differences, by kind: see [records-older-tasks.txt](records-older-tasks.txt) (2 lines). Document root: 179 fields and 2 -> 2 stored entries compared; differences: 0 on the root, 0 pages new, gone or changed.
- **Settings and Admin**: layers in both files: 2664 older, 0 with the new prefix. Record differences, by kind: see [records-older-settings.txt](records-older-settings.txt) (2 lines). Document root: 179 fields and 2 -> 2 stored entries compared; differences: 0 on the root, 0 pages new, gone or changed.

**Two side effects of the saves on older layers, both of a kind the assigner accepted in the start note** (every older frame is equal in every pixel, and no other stored value of these layers differs):

- **Settings and Admin, entry order:** 47 older layers have three stored entries in another order, with the same values ("textDirection, layoutDirection, boundVariables" is now "layoutDirection, textDirection, boundVariables"). They are in the six sign-in frames (10, 10, 7, 7, 6 and 6 layers) and 1 in the note of an earlier copy. List: [records-older-settings.txt](records-older-settings.txt).
- **Tasks, sort key of a kit part:** the definition "Logo" on the hidden library page has the sort key "!" instead of "4". It is the only layer on that page, so its order is the same. Lists: [records-older-tasks.txt](records-older-tasks.txt), [sortkeys-tasks.txt](sortkeys-tasks.txt).
- **Ideas:** no difference in the stored record of any older layer.


## Stored records of the new layers against the draft's

These lists name every kind of stored value that differs between a copied layer and its draft layer, with counts: IDs, the place, the link of a color to the document's setting, the color the link gives, font digests and direction entries.

- Ideas: [records-new-ideas.txt](records-new-ideas.txt)
- Tasks: [records-new-tasks.txt](records-new-tasks.txt)
- Settings and Admin: [records-new-settings.txt](records-new-settings.txt)

## Reopen check

Each document was opened once more in a fresh editor after the save, and the editor's picture of each copied frame was compared with its picture at save time. Pixels that differ, all and inside the box of an icon:

| Document | Frames with a difference | Pixels (all frames) | Inside icon boxes | Icons hit | List |
|---|---|---|---|---|---|
| Ideas | 20 of 25 | 490 | 490 | git-fork, pencil, trash-2 | [reopen-ideas.json](reopen-ideas.json) |
| Tasks | 3 of 5 | 28 | 28 | pencil | [reopen-tasks.json](reopen-tasks.json) |
| Settings and Admin | 0 of 4 | 0 | 0 | none | [reopen-settings.json](reopen-settings.json) |

The pictures drawn from the saved files do not have these differences: every copied frame equals its control picture in every pixel.


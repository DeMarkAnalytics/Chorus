# Acceptance criteria evidence frames copied into the official "Tasks" design document

Evidence for Chorus task `dd5d8221` (copy task of the proposal "Show Markdown formatting in acceptance criteria evidence", `a2f4d8a4`, built in Chorus#341). Not for merge.

- Document: Tasks, `928f6e13-5ce9-485a-9889-c99b884a6c21`
- Before: revision `802858ca-354c-4c16-8ed4-ffebcd87075c` (named "Kit update taken: new colors (task fbd4704b), 2026-12-31")
- After: revision `7eb3da58-5257-4e35-8b53-d31dfcb0d292`, named version `584416bd-21f7-4efc-903b-72a0a8cdb466` "Acceptance criteria evidence frames copied from the approved draft (task dd5d8221), 2026-12-31"
- Approved draft: `39b3b44b-8fc5-4c7d-81a7-5bbce1706768`, revision `dea57fcb-1555-4d26-b0d9-00561c4c6ac0` (the revision of the pictures pinned at the approval)

## The page before and after

Both drawn from the saved files at a quarter of the size.

| Before | After |
|---|---|
| ![before](page-before.png) | ![after](page-after.png) |

## The 15 frames

Each picture shows the approved draft frame on the left and the copied frame on the right. Both are drawn from the saved files by the same renderer at twice the size.

"Linked colors" counts the texts and icons that were linked to a color setting in the draft. They are linked to the kit setting with the new name in the Tasks document (`app-foreground`, `app-muted-foreground`, `app-primary`) and show its value, so these texts and icons are a shade different from the approved pictures. Everything else has the approved color.

"Against the control picture": the copied frame against the approved frame drawn with the new values of the linked colors. Equal means that nothing but the linked colors differs from the approved frame.

| Frame | Layer ID | Kind | Place | Size | Linked colors | Against the control picture | Approved and copied |
|---|---|---|---|---|---|---|---|
| Task panel · Acceptance criteria · Light | `1:1141` | replaces the old frame in place, same layer ID | 3194, 0 | 480 × 1226 | 53 | equal in every pixel | [picture](pair-panel-light.png) |
| Task panel · Acceptance criteria · Dark | `1115917295:270` | new | 3774, 0 | 480 × 1226 | 53 | equal in every pixel | [picture](pair-panel-dark.png) |
| Evidence · Opened long text · Show less | `1115917295:519` | new | 4354, 0 | 480 × 756 | 28 | equal in every pixel | [picture](pair-ev-open.png) |
| Evidence · Table and code block wider than the box | `1115917295:632` | new | 4934, 0 | 480 × 794 | 30 | equal in every pixel | [picture](pair-ev-wide.png) |
| Evidence · Headings | `1115917295:762` | new | 5514, 0 | 480 × 470 | 13 | equal in every pixel | [picture](pair-ev-heading.png) |
| Evidence · Image from another site | `1115917295:830` | new | 6094, 0 | 480 × 412 | 10 | equal in every pixel | [picture](pair-ev-image.png) |
| Criterion text stays plain (extra) | `1115917295:888` | new | 6674, 0 | 480 × 320 | 8 | equal in every pixel | [picture](pair-ev-plain.png) |
| Board dialog · Criteria not met · Light | `1:1391` | replaces the old frame in place, same layer ID | 3500, 2600 | 640 × 542 | 12 | equal in every pixel | [picture](pair-dialog-light.png) |
| Board dialog · Criteria not met · Dark | `1115917295:991` | new | 4240, 2600 | 640 × 542 | 12 | equal in every pixel | [picture](pair-dialog-dark.png) |
| Board dialog · Criteria not met · Phone · Light | `1115917295:1040` | new | 4980, 2600 | 390 × 844 | 12 | equal in every pixel | [picture](pair-dialog-phone-light.png) |
| Board dialog · Criteria not met · Phone · Dark | `1115917295:1091` | new | 5470, 2600 | 390 × 844 | 12 | equal in every pixel | [picture](pair-dialog-phone-dark.png) |
| Board dialog · Taller than the screen | `1115917295:1140` | new | 5960, 2600 | 1280 × 774 | 40 | equal in every pixel | [picture](pair-dialog-tall.png) |
| Board dialog · Taller than the screen · Phone (extra) | `1115917295:1297` | new | 7340, 2600 | 390 × 915 | 40 | equal in every pixel | [picture](pair-dialog-tall-phone.png) |
| Task panel · Acceptance criteria · Phone · Light | `1:1298` | replaces the old frame in place, same layer ID | 6080, 3700 | 390 × 1426 | 57 | 620 pixels differ, all inside the header word "Chorus" | [picture](pair-panel-phone-light.png) |
| Task panel · Acceptance criteria · Phone · Dark | `1115917295:1714` | new | 7550, 3700 | 390 × 1426 | 57 | 611 pixels differ, all inside the header word "Chorus" | [picture](pair-panel-phone-dark.png) |

The two phone panel frames differ from their control pictures inside the word "Chorus" of the header only: a 15 px text whose box the editor now makes 19 px high where the draft has 20, so the word sits half a pixel lower.

## Values of the linked colors

| Setting in the draft | Approved value, Light / Dark | Setting in Tasks | Value now, Light / Dark | Uses |
|---|---|---|---|---|
| `chorus-foreground` | `#2C2C2C` / `#F2EDE7` | `app-foreground` | `#14211F` / `#E8F0EC` | 180 / 75 |
| `chorus-muted-foreground` | `#6B6B6B` / `#B7ADA3` | `app-muted-foreground` | `#55625F` / `#A3B5B0` | 140 / 62 |
| `chorus-primary` (the logo icon in the phone header) | `#C67A52` / `#C47447` | `app-primary` | `#0E3B38` / `#69BFB9` | 3 / 3 |

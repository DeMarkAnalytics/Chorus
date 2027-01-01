# Pending wake and dismiss frames copied into the official "Notifications and Questions" design document

Evidence for Chorus task `77fbbc9c` (copy task of the proposal "Pending page: wake a stopped agent, or dismiss the item", `e9ca2c79`, built in Chorus#242, Chorus#243, Chorus#247 and Chorus#260). Not for merge.

- Document: Notifications and Questions, `33f80c75-cee4-44d1-867e-c7971703182d`
- Before: revision `2be5eb6e-4daf-40a5-8d99-708f4ac135f0`, named version `a9c1491e-2735-4063-9ac8-9fd6072310e6` "Kit update taken: new colors (task fbd4704b), 2026-12-31"
- After: revision `390660a8-4c8f-4ee1-87de-f74e02f31931`, named version `9f4263c1-9e0e-49ca-8134-03a9d23e85b7` "Pending wake and dismiss frames copied from the approved draft (task 77fbbc9c), 2027-01-01"
- Approved draft: "Draft: Pending page: wake or dismiss", `30042281-89f2-4cc2-b6b7-ca5bedddf0e2`, revision `5d455b06` (the revision of the pictures pinned at the approval)

Everything on this page is drawn or read from the saved files of these revisions, by the same renderer, without an editor.

## The page before and after

Both at 15 % of the size. The new block is at the end of the page, below the notification rows "Task handed off, Task released".

| Before | After |
|---|---|
| ![before](page-before.png) | ![after](page-after.png) |

## The note above the block

Layer `1498193757:21`, at 0, 12840, 1440 × 179.

![note](note.png)

## The 17 frames

Each picture shows the approved draft frame on the left and the copied frame on the right.

"Linked colors" counts the fills and strokes of texts, boxes and icon parts that are linked to a color setting. The draft linked them to four settings with the old names. In this document they are linked to the settings with the new names and show the UI Kit's values, so they differ from the approved pictures. This is the only allowed difference (assigner's ruling on the task). "Typed colors equal to the draft" counts the colors that were typed in the draft: each has the approved value.

"Picture against the control": the copied frame against the approved frame drawn once more with the kit's values put in for the linked colors. Equal means that nothing but the linked colors differs from the approved frame. The same check fails for all 17 frames against the approved frames with their old values.

| Frame | Layer | Place (x, y) | Size | Layers | Linked colors | Typed colors equal to the draft | Picture against the control | Approved and copy |
|---|---|---|---|---|---|---|---|---|
| Pending page · Execution tab · Light | `1498193757:23` | 0, 13219 | 1100 × 1000 | 165 | 84 | 32 | equal in every pixel | [picture](pair-page-light.png) |
| Pending page · Execution tab · Dark | `1498193757:188` | 1200, 13219 | 1100 × 1000 | 165 | 84 | 32 | equal in every pixel | [picture](pair-page-dark.png) |
| Pending page · Execution tab · Mobile (390) | `1498193757:353` | 2400, 13219 | 390 × 1155 | 166 | 84 | 32 | equal in every pixel | [picture](pair-page-mobile.png) |
| Items · Narrowest phone (320) | `1498193757:519` | 2890, 13219 | 320 × 1105 | 150 | 74 | 32 | equal in every pixel | [picture](pair-items-320.png) |
| Item · Agent out of tokens · Light | `1498193757:669` | 0, 14619 | 760 × 420 | 58 | 28 | 15 | equal in every pixel | [picture](pair-limit-light.png) |
| Item · Agent out of tokens · Dark | `1498193757:727` | 860, 14619 | 760 × 420 | 58 | 28 | 15 | equal in every pixel | [picture](pair-limit-dark.png) |
| Item · Wake waits for an offline agent · Light | `1498193757:785` | 1720, 14619 | 760 × 423 | 62 | 31 | 15 | equal in every pixel | [picture](pair-waiting-light.png) |
| Item · Wake waits for an offline agent · Dark | `1498193757:849` | 2580, 14619 | 760 × 423 | 62 | 31 | 15 | equal in every pixel | [picture](pair-waiting-dark.png) |
| Item · The wake didn't work | `1498193757:911` | 0, 15219 | 760 × 423 | 63 | 30 | 16 | equal in every pixel | [picture](pair-wake-failed.png) |
| Item · Conversation can't be continued | `1498193757:974` | 860, 15219 | 760 × 359 | 56 | 28 | 12 | equal in every pixel | [picture](pair-blocked.png) |
| Item · Long error text · Closed | `1498193757:1030` | 1720, 15219 | 760 × 398 | 52 | 28 | 11 | equal in every pixel | [picture](pair-error-closed.png) |
| Item · Long error text · Open | `1498193757:1082` | 2580, 15219 | 760 × 455 | 52 | 28 | 11 | equal in every pixel | [picture](pair-error-open.png) |
| Item · Wake is working | `1498193757:1134` | 3440, 15219 | 760 × 358 | 55 | 29 | 11 | equal in every pixel | [picture](pair-busy.png) |
| Message · After Dismiss | `1498193757:1189` | 0, 15819 | 440 × 149 | 11 | 7 | 3 | equal in every pixel | [picture](pair-toast-dismiss.png) |
| Message · After "Wake at reset" | `1498193757:1200` | 540, 15819 | 440 × 166 | 11 | 7 | 3 | equal in every pixel | [picture](pair-toast-reset.png) |
| Message · After Wake | `1498193757:1211` | 1080, 15819 | 440 × 166 | 9 | 5 | 3 | equal in every pixel | [picture](pair-toast-wake.png) |
| Item · Dismiss · Pointer on the button (proposed) | `1498193757:1220` | 1620, 15819 | 760 × 277 | 27 | 11 | 9 | equal in every pixel | [picture](pair-tooltip.png) |

## Values of the linked colors

| Setting in the draft | Approved value, Light / Dark | Setting in this document | Value now, Light / Dark | Linked paints, Light / Dark frames |
|---|---|---|---|---|
| `chorus-foreground` | `#2C2C2C` / `#F2EDE7` | `app-foreground` | `#14211F` / `#E8F0EC` | 155 / 47 |
| `chorus-muted-foreground` | `#6B6B6B` / `#B7ADA3` | `app-muted-foreground` | `#55625F` / `#A3B5B0` | 232 / 72 |
| `chorus-primary` | `#C67A52` / `#C47447` | `app-primary` | `#0E3B38` / `#69BFB9` | 61 / 17 |
| `chorus-primary-foreground` | `#FFFFFF` / `#FFFFFF` | `app-primary-foreground` | `#F1F6F2` / `#06231F` | 26 / 7 |

617 linked paints in all: 370 on texts and boxes, and 247 on the parts of 137 icons. Nothing was unlinked and nothing was newly linked. 267 typed colors have the approved values. 14 frames are Light, 3 are Dark.

Lowest contrast of a linked text on a typed surface: the count "3" on the active tab in Dark, `#A3B5B0` on `#4A443F`, 4.47 to 1 (approved frame: `#B7ADA3` on `#4A443F`, 4.35 to 1). Every other linked text or icon is at 5.70 to 1 or more.

## No other frame changed

Every top-level layer of the file before, drawn from the file before and from the file after and compared in all four channels, and its stored description (the layer tree as text) compared as text.

The file before has 34 top-level layers: 30 on the page "Notifications and Questions" and 4 on "Icons". All 34 pictures are equal in every pixel, and all 34 stored descriptions are equal. A second compare, layer by layer over every property the file reader gives (2364 layers inside these 34), finds no difference in any property that is drawn. The file after has 1224 layers more (the 17 frames: 1222, the note: 2), none fewer. The 38 color settings have the same IDs, names and values.

| Page | Layer | Name | Place (x, y) | Size | Picture before and after | Stored description before and after |
|---|---|---|---|---|---|---|
| Notifications and Questions | `1:3` | Notification - Sidebar Bell Placement | 0, 0 | 280 × 720 | equal in every pixel | equal |
| Notifications and Questions | `1:39` | Notification - Panel Dropdown | 380, 0 | 380 × 560 | equal in every pixel | equal |
| Notifications and Questions | `1:86` | Notification - Preferences | 860, 0 | 640 × 720 | equal in every pixel | equal |
| Notifications and Questions | `1:127` | Notification - Panel Open (Full Screen) | 1600, 0 | 1280 × 800 | equal in every pixel | equal |
| Notifications and Questions | `1:254` | Mobile - Notifications | 4120, 1180 | 390 × 844 | equal in every pixel | equal |
| Notifications and Questions | `1:280` | Chorus - Questions Task Detail Questions — Light | 0, 2224 | 560 × 460 | equal in every pixel | equal |
| Notifications and Questions | `1:311` | Chorus - Questions Task Detail Questions — Dark | 700, 2224 | 560 × 460 | equal in every pixel | equal |
| Notifications and Questions | `1:342` | Chorus - Questions Task Cards (Questions pending) — Light | 0, 2784 | 480 × 340 | equal in every pixel | equal |
| Notifications and Questions | `1:360` | Chorus - Questions Task Cards (Questions pending) — Dark | 700, 2784 | 480 × 340 | equal in every pixel | equal |
| Notifications and Questions | `1:378` | Chorus - Questions Submit Blocked Tooltip — Light | 0, 3224 | 560 × 240 | equal in every pixel | equal |
| Notifications and Questions | `1:385` | Chorus - Questions Submit Blocked Tooltip — Dark | 700, 3224 | 560 × 240 | equal in every pixel | equal |
| Notifications and Questions | `1:392` | Chorus - Questions Withdraw Confirm Dialog — Light | 0, 3564 | 600 × 340 | equal in every pixel | equal |
| Notifications and Questions | `1:402` | Chorus - Questions Withdraw Confirm Dialog — Dark | 700, 3564 | 600 × 340 | equal in every pixel | equal |
| Notifications and Questions | `1:412` | Chorus - Questions Proposal & Document Detail Questions — Light | 0, 4024 | 1100 × 520 | equal in every pixel | equal |
| Notifications and Questions | `1:479` | Chorus - Questions Proposal & Document Detail Questions — Dark | 1240, 4024 | 1100 × 520 | equal in every pixel | equal |
| Notifications and Questions | `1:546` | Chorus - Questions Proposal & Document Cards (Questions pending) — Light | 0, 4644 | 900 × 340 | equal in every pixel | equal |
| Notifications and Questions | `1:582` | Chorus - Questions Proposal & Document Cards (Questions pending) — Dark | 1040, 4644 | 900 × 340 | equal in every pixel | equal |
| Notifications and Questions | `1:618` | Chorus - Questions Proposal Submit Blocked Menu — Light | 0, 5084 | 600 × 260 | equal in every pixel | equal |
| Notifications and Questions | `1:635` | Chorus - Questions Proposal Submit Blocked Menu — Dark | 740, 5084 | 600 × 260 | equal in every pixel | equal |
| Notifications and Questions | `1:652` | NOTE Approval requests — answering on the Pending page and the item pages (task 24a2ac9d) | 0, 5544 | 3000 × 599 | equal in every pixel | equal |
| Notifications and Questions | `1:654` | Pending — Approval requests — Light | 0, 6343 | 1400 × 2082 | equal in every pixel | equal |
| Notifications and Questions | `1:861` | Pending — Approval requests — Dark | 1560, 6343 | 1400 × 2082 | equal in every pixel | equal |
| Notifications and Questions | `1:1068` | Dialog — Confirm an approval request answer (states) — Light | 0, 8625 | 1680 × 1829 | equal in every pixel | equal |
| Notifications and Questions | `1:1280` | Dialog — Confirm an approval request answer (states) — Dark | 1840, 8625 | 1680 × 1829 | equal in every pixel | equal |
| Notifications and Questions | `1:1492` | Item pages — Approval requests section (states) — Light | 0, 10654 | 1344 × 1397 | equal in every pixel | equal |
| Notifications and Questions | `1:1691` | Item pages — Approval requests section (states) — Dark | 1504, 10654 | 1344 × 1397 | equal in every pixel | equal |
| Notifications and Questions | `1:1890` | Notification - Slack Inbound Health | 3060, 420 | 380 × 560 | equal in every pixel | equal |
| Notifications and Questions | `1:1937` | Notification - Slack Inbound Health — Dark | 3540, 420 | 380 × 560 | equal in every pixel | equal |
| Notifications and Questions | `1:1984` | Notification rows — Task handed off, Task released — Light | 0, 12251 | 424 × 389 | equal in every pixel | equal |
| Notifications and Questions | `1:2018` | Notification rows — Task handed off, Task released — Dark | 584, 12251 | 424 × 389 | equal in every pixel | equal |
| Icons | `1009:3280` | lucide/folder/11x11 | 0, 0 | 11 × 11 | equal in every pixel | equal |
| Icons | `1009:3286` | lucide/lightbulb/15x15 | 27, 0 | 15 × 15 | equal in every pixel | equal |
| Icons | `1009:3294` | lucide/chevron-right/12x12 | 58, 0 | 12 × 12 | equal in every pixel | equal |
| Icons | `1009:3424` | lucide/plus/14x14 | 86, 0 | 14 × 14 | equal in every pixel | equal |

## What the editor wrote besides the frames

- **The order of three stored editor entries on 492 text layers of 10 older frames.** The editor's save wrote the same three entries of its own data with the same values in another order (`textDirection, layoutDirection, boundVariables` became `layoutDirection, textDirection, boundVariables`): 75 texts in each of the two "Pending — Approval requests" frames, 86 and 84 in the two "Dialog — Confirm an approval request answer (states)" frames, 64 in each of the two "Item pages — Approval requests section (states)" frames, 15 in each of the two "Notification - Slack Inbound Health" frames, and 7 in each of the two "Notification rows — Task handed off, Task released" frames. No value differs, and nothing that is drawn differs. Two rehearsals on uploaded copies of the same file did not show this.
- **Page order in the file.** The save of the copy wrote the page "Icons" in front of "Notifications and Questions". One page move put the order back, with the same sort keys as before (`!`, `"`, and `P` for the hidden page).
- **The page's list of layers.** The note and the 17 frames are the last 18 entries. The order of the 30 older entries is as before.
- **The file's preview picture and its size entry.** The preview now shows the page with the new block (143 × 512, before 183 × 512), and the stored height of the drawn area went from 12640 to 16096.
- **The document root.** 179 fields and 2 stored entries compared: no difference. No web address is in the stored data of any layer, before or after.
- **Revisions.** The document went from version 9 to 12: a checkpoint the editor wrote by itself while the frames were drawn (`9b3cfacf`), the save of the copy (`0f14b796`), and the save of the page move (`390660a8`, the named one).

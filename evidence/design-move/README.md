# Design move to OpenPencil: frames to review

The design moved from the frozen `docs/design.pen` into ten OpenPencil documents: 249 frames moved, 27 stay in the archive. 214 frames are ok and 35 are flagged. Seven frames were fixed in OpenPencil after the upload. This page shows the fixed frames, every flagged frame and ten other frames, one from each document. The list of all 249 frames is in [frames.md](frames.md).

## What to check

1. Open each of the ten documents below in your browser.
2. Look at the flagged frames. For each one, accept it as it is or ask for a fix.
3. Look at the ten other frames.
4. Answer on the Chorus task: sign off, and name the differences you accept.

## The documents

Each document has a named version, "Moved from design.pen, 2026-12-25", on the revision given here. The pictures on this page were drawn from these revisions.

| Document | Frames | Flagged | Saved revision |
|---|---|---|---|
| [UI Kit](https://aluminum-falcon.netbird.cloud:8640/documents/613374fe-23ac-4258-a6ca-820e918e72b8) | 3 | 0 | `58d16d11-6234-4b2d-a679-078fb266e6a1` |
| [Projects](https://aluminum-falcon.netbird.cloud:8640/documents/4a653762-0902-4dfd-8b5e-deab4865e73b) | 23 | 6 | `189b8ab6-cad1-428a-bc80-2ef4b60645cc` |
| [Ideas](https://aluminum-falcon.netbird.cloud:8640/documents/2c5f6d1a-0e86-42ac-bce6-cc39d4d1243b) | 25 | 3 | `dd050631-554a-4d30-ba5f-33aeb084f5d9` |
| [Proposals and Documents](https://aluminum-falcon.netbird.cloud:8640/documents/67cc7f83-d451-4e3f-846a-4f6aecf39dbd) | 25 | 4 | `691824b3-e495-45a4-a54a-932f962a78f2` |
| [Tasks](https://aluminum-falcon.netbird.cloud:8640/documents/928f6e13-5ce9-485a-9889-c99b884a6c21) | 41 | 7 | `e33de629-0cc1-4cfc-8c6f-0c0d85a757a7` |
| [Agents](https://aluminum-falcon.netbird.cloud:8640/documents/c0fa545a-f48f-4805-b2a8-4192a8213790) | 32 | 7 | `1966a3c6-973c-457f-a858-deb5da39adfb` |
| [Schedules](https://aluminum-falcon.netbird.cloud:8640/documents/843c8453-b266-4f05-8398-a31b7b430c7d) | 21 | 2 | `0121f9f2-608a-4c5e-a627-4f24b967b27f` |
| [Settings and Admin](https://aluminum-falcon.netbird.cloud:8640/documents/21b5deca-385d-4d2d-8c81-bfa905bffbba) | 21 | 2 | `015adf97-acd6-4b14-80c7-73bc3ecde586` |
| [Pixel View](https://aluminum-falcon.netbird.cloud:8640/documents/0c13f332-4701-4cf2-86f1-7fc39218c0b5) | 28 | 0 | `6b09ad64-e3d0-4e3c-9a9e-a1bd2fd501f0` |
| [Notifications and Questions](https://aluminum-falcon.netbird.cloud:8640/documents/33f80c75-cee4-44d1-867e-c7971703182d) | 30 | 4 | `fc337049-89e4-42ca-9402-91328b69ba14` |

The area documents take their components and colors from the published UI Kit library `chorus-ui-kit`, version `84a4fbe5093c…`. I checked this in every saved document: no variable points outside the kit, and every kit component in a frame is an instance of the published kit.

## Fixed in OpenPencil after the upload (7)

Bob named these fixes on the task. The frozen `design.pen` keeps the old state.

**Idea Tracker - Main List** (`dtZLz`, Ideas) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/2c5f6d1a-0e86-42ac-bce6-cc39d4d1243b#node=1:336)  
The grey box and the black border around the New Idea button are removed.

![dtZLz](img/fixed-dtZLz.png)

**Task Detail Panel** (`1wqLo`, Tasks) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/928f6e13-5ce9-485a-9889-c99b884a6c21#node=1:167)  
The frame is 999 px high (was 900), so both Activity rows fit above Comments.

![1wqLo](img/fixed-1wqLo.png)

**Task Detail Panel (with Dependencies)** (`SSZxp`, Tasks) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/928f6e13-5ce9-485a-9889-c99b884a6c21#node=1:308)  
The frame is 994 px high (was 900), so both Activity rows fit above Comments.

![SSZxp](img/fixed-SSZxp.png)

**Chorus - Project Graph View (Node Selected)** (`x6xsNh`, Projects) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/4a653762-0902-4dfd-8b5e-deab4865e73b#node=1:1638)  
The frame and its task panel are 999 px high (was 900), so both Activity rows fit above Comments.

![x6xsNh](img/fixed-x6xsNh.png)

**Notification - Panel Dropdown** (`bH79n`, Notifications and Questions) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/33f80c75-cee4-44d1-867e-c7971703182d#node=1:39)  
The three description texts wrap inside the panel.

![bH79n](img/fixed-bH79n.png)

**Onboarding - Install Guide (OpenCode tab) (v0.7.0)** (`gKGZ6`, Settings and Admin) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/21b5deca-385d-4d2d-8c81-bfa905bffbba#node=1:475)  
The two long texts under Step 2 and Step 3 wrap inside the card.

![gKGZ6](img/fixed-gKGZ6.png)

**Onboarding - Create Admin Agent (v0.7.0)** (`SEU2G`, Settings and Admin) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/21b5deca-385d-4d2d-8c81-bfa905bffbba#node=1:349)  
The text under Permissions wraps inside the modal. The modal is still taller than the screen (see the flag).

![SEU2G](img/fixed-SEU2G.png)

## Flagged frames (35)

No flagged frame was changed after the upload, except the text fix in `SEU2G`. Tell me which ones you want fixed in OpenPencil.

### Differences from the conversion (7)

These frames differ from `design.pen` because of the conversion or the way the pictures are drawn.

**Desktop - Kanban Blocked Tasks** (`qfhar`, Tasks) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/928f6e13-5ce9-485a-9889-c99b884a6c21#node=1:635)  
From the conversion: the Todo column is 244 px wide and the other three are 272 px. Already in design.pen: the dark tooltip is cut by the next column, and the Todo column has no padding.

![qfhar](img/flag-qfhar.png)

**Chorus - Projects (Grouped)** (`0tGWE`, Projects) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/4a653762-0902-4dfd-8b5e-deab4865e73b#node=1:257)  
The cards have unequal widths: the single cards in the second row and under Ungrouped are 570 px wide, the first-row cards 550 px, so the columns do not line up.

![0tGWE](img/flag-0tGWE.png)

**Agents Dashboard - List overflow — Light** (`alo10194`, Agents) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/c0fa545a-f48f-4805-b2a8-4192a8213790#node=1:1715)  
Small. In the third table (480 px) the right border line is missing where the cut "Stale" pill and the cut link text meet it.

![alo10194](img/flag-alo10194.png)

**Agents Dashboard - List overflow — Dark** (`alo20194`, Agents) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/c0fa545a-f48f-4805-b2a8-4192a8213790#node=1:1909)  
Small. In the third table (480 px) the right border line is missing where the cut "Stale" pill and the cut link text meet it.

![alo20194](img/flag-alo20194.png)

**Task Detail Panel — Acceptance Criteria** (`i1Pnf`, Tasks) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/928f6e13-5ce9-485a-9889-c99b884a6c21#node=1:1141)  
The hourglass before "pending" is missing in pictures drawn without a browser. In the OpenPencil editor it is drawn (checked).

![i1Pnf](img/flag-i1Pnf.png)

**Mobile - Task Detail (AC)** (`9jqTL`, Tasks) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/928f6e13-5ce9-485a-9889-c99b884a6c21#node=1:1298)  
The hourglass before "pending" is missing in pictures drawn without a browser. In the OpenPencil editor it is drawn (checked).

![9jqTL](img/flag-9jqTL.png)

**Idea Tracker - Verify Panel** (`dz0pd`, Ideas) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/2c5f6d1a-0e86-42ac-bce6-cc39d4d1243b#node=1:863)  
The hourglass before "pending" is missing in pictures drawn without a browser. In the OpenPencil editor it is drawn (checked).

![dz0pd](img/flag-dz0pd.png)

The same three places, exported from the OpenPencil editor. The hourglass is there:

![hourglass in the editor](img/editor-hourglass.png)

### Already in design.pen (19)

These defects are in the frozen `design.pen`. The conversion carried them over unchanged.

**Modal - Create Agent (v0.7.0 Permissions)** (`GzE00`, Agents) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/c0fa545a-f48f-4805-b2a8-4192a8213790#node=1:2)  
The Create Agent modal is about 1040 px tall on an 820 px screen. It sticks out above and below.

![GzE00](img/flag-GzE00.png)

**Modal - Edit Agent (v0.7.0 Permissions)** (`g9xEOQ`, Agents) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/c0fa545a-f48f-4805-b2a8-4192a8213790#node=1:128)  
The Edit Agent modal is about 1040 px tall on a 900 px screen. It sticks out above and below.

![g9xEOQ](img/flag-g9xEOQ.png)

**Onboarding - Create Admin Agent (v0.7.0)** (`SEU2G`, Settings and Admin) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/21b5deca-385d-4d2d-8c81-bfa905bffbba#node=1:349)  
The modal is 1048 px tall on an 820 px screen. It sticks out above and below.

![SEU2G](img/flag-SEU2G.png)

**Chorus - @mention cwd Picker** (`zMQTC`, Agents) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/c0fa545a-f48f-4805-b2a8-4192a8213790#node=1:909)  
In the third row of the picker the text "· offline 14m" runs under the Queue button.

![zMQTC](img/flag-zMQTC.png)

**Chorus - Global Search** (`DIpir`, Projects) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/4a653762-0902-4dfd-8b5e-deab4865e73b#node=1:807)  
Behind the search dialog the two group cards are collapsed to a thin line; their text stands on the page without a card.

![DIpir](img/flag-DIpir.png)

**Chorus - Tasks (DAG) with Proposal Filter** (`ZzMh5`, Tasks) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/928f6e13-5ce9-485a-9889-c99b884a6c21#node=1:1603)  
The third zoom button is cut in half by the bottom edge of the graph box.

![ZzMh5](img/flag-ZzMh5.png)

**Chorus - Documents List** (`q2i2n`, Proposals and Documents) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/67cc7f83-d451-4e3f-846a-4f6aecf39dbd#node=1:3)  
The active "All" tab is a small orange blob the size of the word; the tabs have no padding.

![q2i2n](img/flag-q2i2n.png)

**Chorus - Proposal Detail (v2)** (`wQEqV`, Proposals and Documents) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/67cc7f83-d451-4e3f-846a-4f6aecf39dbd#node=1:292)  
Two checklist rows show &amp;quot; as text where quotation marks belong.

![wQEqV](img/flag-wQEqV.png)

**Chorus - Project Overview** (`TeeML`, Projects) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/4a653762-0902-4dfd-8b5e-deab4865e73b#node=1:66)  
Four lines of Recent activity show &amp;quot; as text where quotation marks belong.

![TeeML](img/flag-TeeML.png)

**Agents dashboard session limit bars — Light** (`slbL0000`, Agents) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/c0fa545a-f48f-4805-b2a8-4192a8213790#node=1:2227)  
The description line under the title runs off the right edge and is cut in the middle of a word ("… worst fres").

![slbL0000](img/flag-slbL0000.png)

**Agents dashboard session limit bars — Dark** (`slbD0000`, Agents) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/c0fa545a-f48f-4805-b2a8-4192a8213790#node=1:2329)  
The description line under the title runs off the right edge and is cut in the middle of a word ("… worst fres").

![slbD0000](img/flag-slbD0000.png)

**Mobile - Proposals** (`Oc1gJ`, Proposals and Documents) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/67cc7f83-d451-4e3f-846a-4f6aecf39dbd#node=1:587)  
Two bell icons in the mobile header: one at the right edge and one in the middle.

![Oc1gJ](img/flag-Oc1gJ.png)

**Mobile - Documents** (`KeZHQ`, Proposals and Documents) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/67cc7f83-d451-4e3f-846a-4f6aecf39dbd#node=1:617)  
Two bell icons in the mobile header: one at the right edge and one in the middle.

![KeZHQ](img/flag-KeZHQ.png)

**Mobile - Tasks** (`kdCz2`, Tasks) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/928f6e13-5ce9-485a-9889-c99b884a6c21#node=1:532)  
Two bell icons in the mobile header: one at the right edge and one in the middle.

![kdCz2](img/flag-kdCz2.png)

**Mobile - Tasks Blocked** (`hAjqM`, Tasks) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/928f6e13-5ce9-485a-9889-c99b884a6c21#node=1:1015)  
Two bell icons in the mobile header: one at the right edge and one in the middle.

![hAjqM](img/flag-hAjqM.png)

**Mobile - Force Move Modal** (`aqOxn`, Tasks) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/928f6e13-5ce9-485a-9889-c99b884a6c21#node=1:1063)  
Two bell icons in the mobile header: one at the right edge and one in the middle.

![aqOxn](img/flag-aqOxn.png)

**Mobile - Project Overview** (`kZzPd`, Projects) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/4a653762-0902-4dfd-8b5e-deab4865e73b#node=1:642)  
Two bell icons in the mobile header: one at the right edge and one in the middle.

![kZzPd](img/flag-kZzPd.png)

**Mobile - Group Dashboard** (`UeGyW`, Projects) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/4a653762-0902-4dfd-8b5e-deab4865e73b#node=1:697)  
Two bell icons in the mobile header: one at the right edge and one in the middle.

![UeGyW](img/flag-UeGyW.png)

**Mobile - Settings** (`wf0Ha`, Settings and Admin) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/21b5deca-385d-4d2d-8c81-bfa905bffbba#node=1:16)  
Two bell icons in the mobile header: one at the right edge and one in the middle.

![wf0Ha](img/flag-wf0Ha.png)

### Already in design.pen, small (9)

Small defects from `design.pen` that a person may notice.

**Mobile - Drawer Open** (`6YthZ`, Projects) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/4a653762-0902-4dfd-8b5e-deab4865e73b#node=1:758)  
The Activity row of the drawer has no icon; its label starts 26 px left of the other labels.

![6YthZ](img/flag-6YthZ.png)

**Notification - Preferences** (`B1wOt`, Notifications and Questions) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/33f80c75-cee4-44d1-867e-c7971703182d#node=1:86)  
The four switches drawn as on (orange) have the knob on the left, like the off switch.

![B1wOt](img/flag-B1wOt.png)

**Chorus - Schedules (folded table, 768px) — Light** (`schFoldLight000`, Schedules) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/843c8453-b266-4f05-8398-a31b7b430c7d#node=1:979)  
The profile circle at the foot of the sidebar is empty. Other Schedules frames show initials there.

![schFoldLight000](img/flag-schFoldLight000.png)

**Chorus - Schedules (folded table, 768px) — Dark** (`schFoldDark000`, Schedules) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/843c8453-b266-4f05-8398-a31b7b430c7d#node=1:1103)  
The profile circle at the foot of the sidebar is empty. Other Schedules frames show initials there.

![schFoldDark000](img/flag-schFoldDark000.png)

**Chorus - Questions Proposal & Document Detail Questions — Dark** (`qrD0067`, Notifications and Questions) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/33f80c75-cee4-44d1-867e-c7971703182d#node=1:479)  
The left card has no visible outline in Dark: border and fill have almost the same color.

![qrD0067](img/flag-qrD0067.png)

**Notification - Slack Inbound Health** (`slhl0001`, Notifications and Questions) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/33f80c75-cee4-44d1-867e-c7971703182d#node=1:1890)  
The "Slack operations" label has no visible pill and the icon has no visible tile; both have the color of the row.

![slhl0001](img/flag-slhl0001.png)

**Notification - Slack Inbound Health — Dark** (`slhl0100`, Notifications and Questions) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/33f80c75-cee4-44d1-867e-c7971703182d#node=1:1937)  
The "Slack operations" label has no visible pill and the icon has no visible tile; both have the color of the row.

![slhl0100](img/flag-slhl0100.png)

**Idea Tracker - Overview Tab with Reports List** (`whWtH`, Ideas) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/2c5f6d1a-0e86-42ac-bce6-cc39d4d1243b#node=1:1275)  
The white middle panel ends at 758 of 1100 px; below it is an empty block in another shade.

![whWtH](img/flag-whWtH.png)

**Idea Tracker - Verify Elaborate (ready)** (`Moiwv`, Ideas) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/2c5f6d1a-0e86-42ac-bce6-cc39d4d1243b#node=1:1800)  
The third question card runs under the green status bar; its bottom border is covered.

![Moiwv](img/flag-Moiwv.png)

## Ten other frames, one from each document

**Schedule builder** (`A47dCK`, UI Kit) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/613374fe-23ac-4258-a6ca-820e918e72b8#node=4243:948105907)

![A47dCK](img/other-A47dCK.png)

**Chorus - Projects List (Mobile)** (`2ROTz`, Projects) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/4a653762-0902-4dfd-8b5e-deab4865e73b#node=1:1387)

![2ROTz](img/other-2ROTz.png)

**Idea Detail Panel** (`9KawK`, Ideas) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/2c5f6d1a-0e86-42ac-bce6-cc39d4d1243b#node=1:44)

![9KawK](img/other-9KawK.png)

**Designs panel — proposal & document sidebar states — Light** (`dsgnL000`, Proposals and Documents) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/67cc7f83-d451-4e3f-846a-4f6aecf39dbd#node=1:1334)

![dsgnL000](img/other-dsgnL000.png)

**Dialog — Hand off task (states) — Light** (`hndL000`, Tasks) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/928f6e13-5ce9-485a-9889-c99b884a6c21#node=1:2258)

![hndL000](img/other-hndL000.png)

**Agent capability inventory — Dark** (`capInv123`, Agents) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/c0fa545a-f48f-4805-b2a8-4192a8213790#node=1:2165)

![capInv123](img/other-capInv123.png)

**Modal - Edit Schedule (Calendar tab) — Light** (`schTabCalLight000`, Schedules) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/843c8453-b266-4f05-8398-a31b7b430c7d#node=1:1455)

![schTabCalLight000](img/other-schTabCalLight000.png)

**Settings Teams — Light** (`teamsUi71`, Settings and Admin) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/21b5deca-385d-4d2d-8c81-bfa905bffbba#node=1:551)

![teamsUi71](img/other-teamsUi71.png)

**Dialog - Pixel Workspace full size (1440 × 900 browser) — Light** (`pvfsLF00`, Pixel View) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/0c13f332-4701-4cf2-86f1-7fc39218c0b5#node=1:848)

![pvfsLF00](img/other-pvfsLF00.png)

**Dialog — Confirm an approval request answer (states) — Light** (`apdL000`, Notifications and Questions) — [open in OpenPencil](https://aluminum-falcon.netbird.cloud:8640/documents/33f80c75-cee4-44d1-867e-c7971703182d#node=1:1068)

![apdL000](img/other-apdL000.png)

## How the frames were checked

- I converted the frozen `design.pen` (249 frames) and six fresh reviewers looked at every frame, in 401 tiles at full size.
- After the upload, the kit publish and the fixes, I downloaded every saved document and drew every frame again with the same OpenPencil version, fonts and scale.
- 241 pictures are the same file, byte for byte, as the pictures the reviewers looked at. The seven that differ are the seven fixed frames, and I looked at those again from the saved documents.
- `hmFUH` is a hidden note and has no picture. In the saved Agents document it is there, still hidden, with the same text.
- I opened all ten documents in the OpenPencil editor and looked at 26 frames there, among them the three hourglass frames. The editor showed no problem that the pictures do not show.
- Known and not flagged: 59 icons have no icon name in `design.pen` and draw as an empty gap (Projects 10, Ideas 15, Tasks 34).

# "Blockers to clear" frames copied into the official "Agents" design document

Evidence for Chorus task `6374c655` (copy task of the proposal "Blockers to clear" list in the Queue tab, `67008b50`). Not for merge.

- Document: Agents, `c0fa545a-f48f-4805-b2a8-4192a8213790`
- Before: revision `bbf2e952-c326-4c51-a777-48e57dfb4d98`, named version `41034d6a-25c2-486a-8e6d-927b15f15695` "Two viewer frames without the Session limits tab moved to Archive (task 43534beb), 2027-01-01"
- After: revision `39b76113-01e5-4d9e-ac93-31616993e672`, named version `d92d1356-c99d-4d86-b949-0f3767c9a10c` "Blockers to clear frames (Part B) copied in, with the group Nobody named (task 6374c655), 2027-01-01"
- Approved draft: `81cbf306-f3e8-4551-835c-e2ab2822ab7b`, revision `b7e8fb6e`, frames `1944457523:2722`, `1944457523:3046`, `1944457523:3369` and `1944457523:3607`

All pictures are drawn from the saved files by the same renderer at twice the size, and shown here at the normal size.

## The page "Agents" before and after

At 0.15 of the size. The four new frames stand at the lower right, below the Queue frames. No frame moved.

| Before | After |
|---|---|
| ![before](page-before.png) | ![after](page-after.png) |

## The four copied frames

Each picture shows the approved draft frame on the left, with the caption band the draft has at its top, and the copied frame on the right. The copy has no caption band and is set lower in the picture by the band's height, so the two screens stand side by side.

| Frame | Layer | Place (x, y) | Size | Layers | Against the approved picture | Approved and copy |
|---|---|---|---|---|---|---|
| Agent page - Queue, blockers to clear (B1) — Light | `1744393923:21` | 6160, 13823 | 1440 × 1485 | 360 (19 in the new group) | above the new group 23 pixels differ by at most 2 of 255 levels (outside the count); below it 0 | [picture](pair-b-light.png) |
| Agent page - Queue, blockers to clear (B1) — Dark | `1744393923:381` | 7700, 13823 | 1440 × 1485 | 359 (19 in the new group) | above the new group 23 pixels differ by at most 3 of 255 levels (outside the count); below it 0 | [picture](pair-b-dark.png) |
| Agent page - Queue, blockers to clear (B1), Phone — Light | `1744393923:740` | 9240, 13823 | 390 × 1642 | 239 | equal outside the count and the button | [picture](pair-b-phone-light.png) |
| Agent page - Queue, blockers to clear (B1), Phone — Dark | `1744393923:979` | 9730, 13823 | 390 × 1642 | 239 | equal outside the count and the button, apart from 1 pixel by 1 of 255 levels | [picture](pair-b-phone-dark.png) |

"Against the approved picture" compares the copy with the approved frame cut off below its caption band. On the desktop frames the part below the new group is compared after moving it up by the group's height (86 px).

## What differs from the approved frames

1. **No caption band.** The draft frames have an explaining text at the top (52 px on the desktop frames, 68 px on the phone frames). The official frames have none, as the other frames of the page.
2. **Frame names** follow the names of the Queue frames on the page ("Agent page - Queue, blockers to clear (B1) ...").
3. **Two icons are drawn from the draft's own paths** and not by their icon name ("Back to Agents" arrow in all four frames, "Workspace users" in the two desktop frames), because the editor now draws the icon named "users" in another shape than the approved frame shows. This is the source of the 23 pixels in the desktop frames.
4. **The group "Nobody named"** is added to the two desktop frames as the built list shows it (Chorus#339): between the agent's group and "Outside Chorus", with one row. The row is a manual block on a task outside the queue, with no person or agent named: the reason, below it a link to that task, the task it holds up, the waiting time, the priority and "Open task". The desktop frames are 86 px higher for it (1399 to 1485 px).
5. **The count** next to "Blockers to clear" reads 7 in place of 6 in all four frames.
6. **The phone frames stay closed** with their 5 rows; their button reads "+2 more" in place of "+1 more". The new group is not visible on the phone frames: it is among the rows behind the button. It is only visible on the desktop frames.

The group is made from layers of the frame's own "Outside Chorus" group, so its sizes, spacing and colors are the approved ones. The link line below the reason uses the size of the approved second line (12 px) and the approved link color. The "Low" badge uses the colors of the "Low" badge in the approved Queue frames (A2).

Layer by layer against the approved frames: every layer of the draft frame has its layer in the copy, with the same stored values apart from the points above (desktop: 341 and 340 layers paired, 19 new layers of the group; phone: 239 layers each). All colors of the four frames are typed-in values, as in the draft; the draft links no color to a setting, so no color name had to change.

### The new group

The list before (approved) and after (copy): [Light](group-light.png), [Dark](group-dark.png).

## The other frames are unchanged

Three comparisons of the file before (`bbf2e952`) with the file after (`39b76113`):

1. **Layer by layer.** All 89 top-level layers that were in the file before (87 on the three pages and 2 on the editor's hidden page for library definitions; 14,615 layers with their contents) are stored in the file after without any difference. 1,197 layers were added, all inside the four new frames; none was removed. The 38 settings (variables) are the same. Three layers that were there before differ, none of them a frame: the page "Agents" has four more entries at the end of its list of children, the document's list of pages has another order, and the page "Archive" (`949310058:5280`) has another stored sort key in its editor data (`$` before, `"O` after), which is the stored form of the page order repair (see "Side effects"). The third one was found by the task review with a stricter comparison (every stored key, editor data included, bytes by content): 14,617 of the 14,620 earlier layers are identical.
2. **Pictures.** Each of the 87 top-level layers of the three pages was drawn from the file before and from the file after. 86 pictures are equal in every pixel. The 87th layer is hidden and the renderer draws nothing for it, in both files.
3. **Stored description.** The description of each of the 87 layers (all its contents as text) is equal, character for character, in both files.

| Page | Layer | Name | Place (x, y) | Size | Picture before and after | Stored description before and after |
|---|---|---|---|---|---|---|
| Agents | `1:2` | Modal - Create Agent (v0.7.0 Permissions) | 3080, 1400 | 1440 × 820 | equal in every pixel | equal |
| Agents | `1:128` | Modal - Edit Agent (v0.7.0 Permissions) | 4620, 1400 | 1440 × 900 | equal in every pixel | equal |
| Agents | `1:249` | Modal - Create API Key (Success + Install Guide) | 6140, 0 | 1440 × 1200 | equal in every pixel | equal |
| Agents | `1:294` | Chorus - Daemon Conversations (Modal) | 0, 3308 | 1440 × 940 | equal in every pixel | equal |
| Agents | `1:510` | Mobile - Daemon Conversations (List) | 3812, 3308 | 390 × 844 | equal in every pixel | equal |
| Agents | `1:579` | Mobile - Daemon Transcript (Drill-down) | 4302, 3308 | 390 × 844 | equal in every pixel | equal |
| Agents | `1:663` | Chorus - Agent Presence Popover | 1580, 3308 | 1440 × 940 | equal in every pixel | equal |
| Agents | `1:765` | Component - Daemon Connect CTA (Prominent) | 3140, 3308 | 520 × 305 | equal in every pixel | equal |
| Agents | `1:782` | Chorus - Presence Popover (cwd drill-down) | 4812, 3308 | 1440 × 940 | equal in every pixel | equal |
| Agents | `1:909` | Chorus - @mention cwd Picker | 6372, 3308 | 620 × 760 | equal in every pixel | equal |
| Agents | `1:967` | Chorus - Assign Task (pin cwd) | 7112, 3308 | 620 × 760 | equal in every pixel | equal |
| Agents | `1:1026` | Chorus - Ad-hoc Send (pick path, live) | 7852, 3308 | 620 × 760 | equal in every pixel | equal |
| Agents | `1:1081` | NOTE Screen 1 — Presence popover, cwd drill-down (idea A · Q1=a, Q5, Q6) | 4784, 2930 | 560 × 284 | equal in every pixel | equal |
| Agents | `1:1083` | NOTE Screen 2 — @mention secondary cwd picker (idea A · Q3=b, Q4, Q7=c) | 6372, 3014 | 560 × 221 | equal in every pixel | equal |
| Agents | `1:1085` | NOTE Screen 3 — Assign task, pin a cwd (idea A · Q2=c, Q4 durable, Q7=c) | 7112, 3014 | 560 × 179 | equal in every pixel | equal |
| Agents | `1:1087` | NOTE Screen 4 — Ad-hoc send, live (idea A · Q4 live gate) | - | 560 × 158 | hidden layer, the renderer draws nothing | equal |
| Agents | `1:1089` | NOTE R2 host decision | 4784, 2500 | 880 × 305 | equal in every pixel | equal |
| Agents | `1:1091` | Chorus - Path & Host Truncation (spec) | 4812, 4368 | 620 × 727 | equal in every pixel | equal |
| Agents | `1:2103` | Agent capability inventory — Light | 0, 5295 | 980 × 740 | equal in every pixel | equal |
| Agents | `1:2165` | Agent capability inventory — Dark | 1100, 5295 | 980 × 740 | equal in every pixel | equal |
| Agents | `949310058:9` | Agents - List — Light | 0, 6235 | 1440 × 900 | equal in every pixel | equal |
| Agents | `949310058:430` | Agents - List — Dark | 1540, 6235 | 1440 × 900 | equal in every pixel | equal |
| Agents | `949310058:850` | Agents - Grid — Light | 0, 7235 | 1440 × 900 | equal in every pixel | equal |
| Agents | `949310058:1281` | Agents - Grid — Dark | 1540, 7235 | 1440 × 900 | equal in every pixel | equal |
| Agents | `949310058:1711` | Agent page - Capabilities — Light | 0, 8235 | 1440 × 1044 | equal in every pixel | equal |
| Agents | `949310058:2044` | Agent page - Capabilities — Dark | 1540, 8235 | 1440 × 1044 | equal in every pixel | equal |
| Agents | `949310058:2376` | Agent page - Sessions — Light | 0, 9385 | 1440 × 972 | equal in every pixel | equal |
| Agents | `949310058:2681` | Agent page - Sessions — Dark | 1540, 9385 | 1440 × 972 | equal in every pixel | equal |
| Agents | `949310058:2985` | Agent page - Sessions, none active — Light | 0, 10465 | 1440 × 900 | equal in every pixel | equal |
| Agents | `949310058:3202` | Agent page - Sessions, none active — Dark | 1540, 10465 | 1440 × 900 | equal in every pixel | equal |
| Agents | `949310058:3418` | Agent page - Session limits — Light | 0, 11465 | 1440 × 1046 | equal in every pixel | equal |
| Agents | `949310058:3767` | Agent page - Session limits — Dark | 1540, 11465 | 1440 × 1046 | equal in every pixel | equal |
| Agents | `949310058:4115` | Agent page - Session limits, 1440×900 screen scrolled to the end — Light | 0, 12615 | 1440 × 900 | equal in every pixel | equal |
| Agents | `949310058:4465` | Agent page - Session limits, 1440×900 screen scrolled to the end — Dark | 1540, 12615 | 1440 × 900 | equal in every pixel | equal |
| Agents | `949310058:4814` | Agent page - Phone, above the tabs — Light | 0, 13615 | 390 × 1259 | equal in every pixel | equal |
| Agents | `949310058:5047` | Agent page - Phone, above the tabs — Dark | 1540, 13615 | 390 × 1259 | equal in every pixel | equal |
| Agents | `114557902:7` | NOTE Permission help texts: owner's design access (task 1cb14a9f) | 0, 15074 | 860 × 842 | equal in every pixel | equal |
| Agents | `114557902:69` | Permissions — role menu and Design row by owner role — Light | 0, 16016 | 1704 × 826 | equal in every pixel | equal |
| Agents | `114557902:480` | Permissions — role menu and Design row by owner role — Dark | 1804, 16016 | 1704 × 826 | equal in every pixel | equal |
| Agents | `114557902:891` | Settings - Create API Key (owner can only view designs) — Light | 0, 16942 | 880 × 1067 | equal in every pixel | equal |
| Agents | `114557902:1043` | Settings - Create API Key (owner can only view designs) — Dark | 980, 16942 | 880 × 1067 | equal in every pixel | equal |
| Agents | `114557902:1193` | Settings - Create API Key, role menu open (owner can only view designs) — Light | 1960, 16942 | 880 × 1067 | equal in every pixel | equal |
| Agents | `114557902:1371` | Settings - Create API Key, role menu open (owner can only view designs) — Dark | 2940, 16942 | 880 × 1067 | equal in every pixel | equal |
| Agents | `114557902:1549` | Settings - Edit Agent, Designer role (owner can only view designs) — Light | 0, 18109 | 728 × 1067 | equal in every pixel | equal |
| Agents | `114557902:1683` | Settings - Edit Agent, Designer role (owner can only view designs) — Dark | 828, 18109 | 728 × 1067 | equal in every pixel | equal |
| Agents | `114557902:1817` | Permissions at 390px (owner can only view designs) — Light | 1656, 18109 | 852 × 628 | equal in every pixel | equal |
| Agents | `114557902:1975` | Permissions at 390px (owner can only view designs) — Dark | 2608, 18109 | 852 × 628 | equal in every pixel | equal |
| Agents | `114557902:2133` | NOTE Create Agent and Edit Agent: permission form replaced (task 7087aa8e) | 3080, 710 | 1200 × 480 | equal in every pixel | equal |
| Agents | `1624169417:670` | Agent page - Session limits, company default only — Light | 3080, 11465 | 1440 × 1018 | equal in every pixel | equal |
| Agents | `1624169417:979` | Agent page - Session limits, company default only — Dark | 4620, 11465 | 1440 × 1018 | equal in every pixel | equal |
| Agents | `795754463:21` | Agent page - Queue, full queue (A1) — Light | 6160, 8235 | 1440 × 1460 | equal in every pixel | equal |
| Agents | `795754463:410` | Agent page - Queue, full queue (A1) — Dark | 7700, 8235 | 1440 × 1460 | equal in every pixel | equal |
| Agents | `795754463:798` | Agent page - Queue, full queue (A1), Phone — Light | 9240, 8235 | 390 × 961 | equal in every pixel | equal |
| Agents | `795754463:931` | Agent page - Queue, full queue (A1), Phone — Dark | 9730, 8235 | 390 × 961 | equal in every pixel | equal |
| Agents | `795754463:1064` | Agent page - Queue, opened queue (A2) — Light | 6160, 9795 | 1440 × 1156 | equal in every pixel | equal |
| Agents | `795754463:1289` | Agent page - Queue, opened queue (A2) — Dark | 7700, 9795 | 1440 × 1156 | equal in every pixel | equal |
| Agents | `795754463:1513` | Agent page - Queue, blocked tasks (A3) — Light | 6160, 11051 | 1440 × 803 | equal in every pixel | equal |
| Agents | `795754463:1725` | Agent page - Queue, blocked tasks (A3) — Dark | 7700, 11051 | 1440 × 803 | equal in every pixel | equal |
| Agents | `795754463:1934` | Agent page - Queue, blocked tasks (A3), Phone — Light | 9240, 11051 | 390 × 952 | equal in every pixel | equal |
| Agents | `795754463:2088` | Agent page - Queue, blocked tasks (A3), Phone — Dark | 9730, 11051 | 390 × 952 | equal in every pixel | equal |
| Agents | `795754463:2242` | Agent page - Queue, empty queue (A4) — Light | 6160, 12103 | 1440 × 760 | equal in every pixel | equal |
| Agents | `795754463:2332` | Agent page - Queue, empty queue (A4) — Dark | 7700, 12103 | 1440 × 760 | equal in every pixel | equal |
| Agents | `795754463:2421` | Agent page - Queue, empty queue (A4), Phone — Light | 9240, 12103 | 390 × 588 | equal in every pixel | equal |
| Agents | `795754463:2455` | Agent page - Queue, empty queue (A4), Phone — Dark | 9730, 12103 | 390 × 588 | equal in every pixel | equal |
| Agents | `795754463:2489` | Agent page - Queue, partly empty (A5) — Light | 6160, 12963 | 1440 × 760 | equal in every pixel | equal |
| Agents | `795754463:2597` | Agent page - Queue, partly empty (A5) — Dark | 7700, 12963 | 1440 × 760 | equal in every pixel | equal |
| Icons | `1005:4059` | lucide/folder/11x11 | 0, 0 | 11 × 11 | equal in every pixel | equal |
| Icons | `1005:8025` | lucide/folder-x/11x11 | 116, 0 | 11 × 11 | equal in every pixel | equal |
| Icons | `1005:4065` | lucide/lightbulb/15x15 | 27, 0 | 15 × 15 | equal in every pixel | equal |
| Icons | `1005:4073` | lucide/chevron-right/12x12 | 58, 0 | 12 × 12 | equal in every pixel | equal |
| Icons | `1005:4203` | lucide/plus/14x14 | 86, 0 | 14 × 14 | equal in every pixel | equal |
| Archive | `1:1135` | Chorus - Agents Dashboard (List View) — Light | 0, 5973 | 1440 × 1040 | equal in every pixel | equal |
| Archive | `1:1272` | Chorus - Agents Dashboard (Grid View) — Light | 1540, 5973 | 1440 × 1040 | equal in every pixel | equal |
| Archive | `1:1425` | Chorus - Agents Dashboard (List View) — Dark | 0, 7213 | 1440 × 1040 | equal in every pixel | equal |
| Archive | `1:1562` | Chorus - Agents Dashboard (Grid View) — Dark | 1540, 7213 | 1440 × 1040 | equal in every pixel | equal |
| Archive | `1:1715` | Agents Dashboard - List overflow — Light | 3080, 5295 | 1088 × 1234 | equal in every pixel | equal |
| Archive | `1:1909` | Agents Dashboard - List overflow — Dark | 4268, 5295 | 1088 × 1234 | equal in every pixel | equal |
| Archive | `1:2227` | Agents dashboard session limit bars — Light | 0, 9393 | 980 × 652 | equal in every pixel | equal |
| Archive | `1:2329` | Agents dashboard session limit bars — Dark | 1100, 9393 | 980 × 652 | equal in every pixel | equal |
| Archive | `1:2431` | Agent detail - Capabilities — Light | 0, 10245 | 1168 × 860 | equal in every pixel | equal |
| Archive | `1:2525` | Agent detail - Session limits — Light | 0, 11245 | 1168 × 600 | equal in every pixel | equal |
| Archive | `1:2608` | Agent detail - Capabilities — Dark | 1280, 10245 | 1168 × 860 | equal in every pixel | equal |
| Archive | `1:2702` | Agent detail - Session limits — Dark | 1280, 11245 | 1168 × 600 | equal in every pixel | equal |
| Archive | `949310058:5281` | NOTE Archived Agents frames (2026-12-29) | 0, 5200 | 1200 × 548 | equal in every pixel | equal |
| Archive | `1624169417:21` | Agent page - Viewer, no Session limits tab — Light | 3080, 8235 | 1440 × 1044 | equal in every pixel | equal |
| Archive | `1624169417:346` | Agent page - Viewer, no Session limits tab — Dark | 4620, 8235 | 1440 × 1044 | equal in every pixel | equal |
| Archive | `974345842:21` | NOTE Archived Agents frames (2027-01-01) | 3080, 7887 | 1200 × 248 | equal in every pixel | equal |

## Side effects of the editor's saves

- **Order of the document's page list.** The save of the copy wrote the pages in the order Archive, Agents, Icons. One repair (moving the pages in the editor) put them back: the file and a fresh editor list Agents, Icons, Archive, as before, and the editor opens on "Agents". The editor's hidden page for library definitions was third in the stored list before and is last now. It is not shown in the editor. The page "Archive" keeps its third place among the shown pages with a new stored sort key.
- **Preview picture of the file.** The editor drew the small preview picture stored in the file (270 × 512) anew. It now shows the four new frames; every pixel that differs from the preview before lies in their place (box x 164 to 269, y 369 to 412).
- **Nothing else.** No layer outside the four frames has a changed value.

## Saves

| Time (UTC) | What | Revision | Document version |
|---|---|---|---|
| 06:07 | state before (named version `41034d6a`) | `bbf2e952` | 19 |
| 06:54 | first run: save of the copy | `dee36e09` | 21 |
| 06:56 | first run: named version `41034d6a` restored | `d767aad5` | 22 |
| 07:20 | second run: save of the copy | `7373b9f1` | 24 |
| 07:24 | second run: page order repair | `39b76113` | 25 |
| 07:28 | version named `d92d1356` (same revision) | `39b76113` | 25 |

The first run was stopped by its own check and put back. Its save had added default direction entries to the stored editor data of 8 layers of the Archive note (nothing visible), and the check "nothing outside the new frames changed" counted that as a difference. The run restored the version named before the copy; the restored file was equal to `bbf2e952` layer by layer. The version history keeps three unnamed checkpoints from this (`eea28fb7`, `dee36e09`, `d767aad5`). The second run did not add such entries.

After the second run the document was opened once more by the check (pages, page shown, pictures of the four frames, export) and closed without a change: the file after this check is byte for byte the file of the page order repair. It was not opened after the version was named.

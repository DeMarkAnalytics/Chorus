# Queue tab frames copied into the official "Agents" design document

Evidence for Chorus task `aca4ca05` (copy task of the proposal "Queue tab on the agent's page", `06269ebf`). Not for merge.

- Document: Agents, `c0fa545a-f48f-4805-b2a8-4192a8213790`
- Before: revision `2978e896-fe05-4c03-9e59-f2a2f7be1b48` (named "Kit update taken: new colors (task fbd4704b), 2026-12-31")
- After: revision `b81a0173-82fe-4bfe-ac61-687a10c265bc`, named version `3d9a03fe-aead-4ec7-bde5-adbf0a33966c` "Queue tab frames copied in, Queue tab in twelve tab rows, colors linked (task aca4ca05), 2027-01-01"
- Approved draft: `81cbf306-f3e8-4551-835c-e2ab2822ab7b`, revision `b7e8fb6e`

All pictures are drawn from the saved files by the same renderer at twice the size, and shown here at the normal size.

## The block of agent page frames before and after

At a sixth of the size. The 16 new frames stand to the right of the frames that were there. No frame moved.

| Before | After |
|---|---|
| ![before](page-before.png) | ![after](page-after.png) |

## Part 1: the 16 approved Queue frames

Each picture shows the approved draft frame on the left, with the caption band the draft has at its top, and the copied frame on the right. The copy has no caption band and is set lower in the picture by the band's height, so the two screens stand side by side.

"Against the approved frame" compares the copy with the approved frame cut off below its caption band. The six phone frames are equal in every pixel. In each of the ten desktop frames, 23 pixels at the edge of the "Back to Agents" arrow differ by at most 3 of 255 levels. All other pixels that differ do so by 1 level: 6 and 12 pixels next to the "Workspace users" icon in the two A2 frames, and 1 to 4 single pixels in five frames. None of this can be seen. The two icons are drawn from the draft's own paths and not by their icon name, because the editor now draws the icon named "users" in another shape than the approved frame shows. Layer by layer, the copies store the same as the approved frames.

| Frame | Layer ID | Place (x, y) | Size | Against the approved frame | Approved and copy |
|---|---|---|---|---|---|
| Agent page - Queue, full queue (A1) — Light | `795754463:21` | 6160, 8235 | 1440 × 1460 | 27 pixels differ, by at most 2 of 255 levels | [picture](pair-a-full-light.png) |
| Agent page - Queue, full queue (A1) — Dark | `795754463:410` | 7700, 8235 | 1440 × 1460 | 26 pixels differ, by at most 3 of 255 levels | [picture](pair-a-full-dark.png) |
| Agent page - Queue, full queue (A1), Phone — Light | `795754463:798` | 9240, 8235 | 390 × 961 | equal in every pixel | [picture](pair-a-full-phone-light.png) |
| Agent page - Queue, full queue (A1), Phone — Dark | `795754463:931` | 9730, 8235 | 390 × 961 | equal in every pixel | [picture](pair-a-full-phone-dark.png) |
| Agent page - Queue, opened queue (A2) — Light | `795754463:1064` | 6160, 9795 | 1440 × 1156 | 29 pixels differ, by at most 2 of 255 levels | [picture](pair-a-open-light.png) |
| Agent page - Queue, opened queue (A2) — Dark | `795754463:1289` | 7700, 9795 | 1440 × 1156 | 36 pixels differ, by at most 3 of 255 levels | [picture](pair-a-open-dark.png) |
| Agent page - Queue, blocked tasks (A3) — Light | `795754463:1513` | 6160, 11051 | 1440 × 803 | 23 pixels differ, by at most 2 of 255 levels | [picture](pair-a-blocked-light.png) |
| Agent page - Queue, blocked tasks (A3) — Dark | `795754463:1725` | 7700, 11051 | 1440 × 803 | 23 pixels differ, by at most 3 of 255 levels | [picture](pair-a-blocked-dark.png) |
| Agent page - Queue, blocked tasks (A3), Phone — Light | `795754463:1934` | 9240, 11051 | 390 × 952 | equal in every pixel | [picture](pair-a-blocked-phone-light.png) |
| Agent page - Queue, blocked tasks (A3), Phone — Dark | `795754463:2088` | 9730, 11051 | 390 × 952 | equal in every pixel | [picture](pair-a-blocked-phone-dark.png) |
| Agent page - Queue, empty queue (A4) — Light | `795754463:2242` | 6160, 12103 | 1440 × 760 | 23 pixels differ, by at most 2 of 255 levels | [picture](pair-a-empty-light.png) |
| Agent page - Queue, empty queue (A4) — Dark | `795754463:2332` | 7700, 12103 | 1440 × 760 | 24 pixels differ, by at most 3 of 255 levels | [picture](pair-a-empty-dark.png) |
| Agent page - Queue, empty queue (A4), Phone — Light | `795754463:2421` | 9240, 12103 | 390 × 588 | equal in every pixel | [picture](pair-a-empty-phone-light.png) |
| Agent page - Queue, empty queue (A4), Phone — Dark | `795754463:2455` | 9730, 12103 | 390 × 588 | equal in every pixel | [picture](pair-a-empty-phone-dark.png) |
| Agent page - Queue, partly empty (A5) — Light | `795754463:2489` | 6160, 12963 | 1440 × 760 | 23 pixels differ, by at most 2 of 255 levels | [picture](pair-a-partly-light.png) |
| Agent page - Queue, partly empty (A5) — Dark | `795754463:2597` | 7700, 12963 | 1440 × 760 | 24 pixels differ, by at most 3 of 255 levels | [picture](pair-a-partly-dark.png) |

## Part 2: the Queue tab in the tab row of the twelve agent page frames

The tab row before (left) and after (right): [Light](tabs-light.png), [Dark](tabs-dark.png).

The Queue tab is a copy of each frame's own tab that is not selected, with the text "Queue", placed second. The frame before and the frame after have the same size, and every pixel that differs lies in the tab row, to the right of the first tab.

| Frame | Layer ID | Tab row layer | New "Queue tab" layer | Row width | Pixels that differ, all inside the tab row |
|---|---|---|---|---|---|
| Agent page - Capabilities — Light | `949310058:1711` | `949310058:1988` | `795754463:2704` | 282 → 342 px | 12609 (box 235.5 × 36.0 px) |
| Agent page - Capabilities — Dark | `949310058:2044` | `949310058:2320` | `795754463:2706` | 282 → 342 px | 12646 (box 235.5 × 36.0 px) |
| Agent page - Sessions — Light | `949310058:2376` | `949310058:2653` | `795754463:2708` | 282 → 342 px | 24545 (box 245.0 × 36.0 px) |
| Agent page - Sessions — Dark | `949310058:2681` | `949310058:2957` | `795754463:2710` | 282 → 342 px | 24587 (box 245.0 × 36.0 px) |
| Agent page - Sessions, none active — Light | `949310058:2985` | `949310058:3192` | `795754463:2712` | 282 → 342 px | 24545 (box 245.0 × 36.0 px) |
| Agent page - Sessions, none active — Dark | `949310058:3202` | `949310058:3408` | `795754463:2714` | 282 → 342 px | 24587 (box 245.0 × 36.0 px) |
| Agent page - Session limits — Light | `949310058:3418` | `949310058:3695` | `795754463:2716` | 282 → 342 px | 12869 (box 235.5 × 36.0 px) |
| Agent page - Session limits — Dark | `949310058:3767` | `949310058:4043` | `795754463:2718` | 282 → 342 px | 12923 (box 235.5 × 36.0 px) |
| Agent page - Session limits, 1440×900 screen scrolled to the end — Light | `949310058:4115` | `949310058:4326` | `795754463:2720` | 282 → 342 px | 12869 (box 235.5 × 36.0 px) |
| Agent page - Session limits, 1440×900 screen scrolled to the end — Dark | `949310058:4465` | `949310058:4676` | `795754463:2724` | 282 → 342 px | 12923 (box 235.5 × 36.0 px) |
| Agent page - Phone, above the tabs — Light | `949310058:4814` | `949310058:5040` | `795754463:2726` | 282 → 342 px | 12609 (box 235.5 × 36.0 px) |
| Agent page - Phone, above the tabs — Dark | `949310058:5047` | `949310058:5273` | `795754463:2728` | 282 → 342 px | 12646 (box 235.5 × 36.0 px) |

## Part 3: colors linked in the four frames of task 678abf84

A color is linked where the document already has a setting for its role. The linked colors now show the value of the setting, as the other linked colors of these frames already did. "Links" reads: number × color before -> setting (color now).

| Frame | Layer ID | Colors linked | Links | Before and after |
|---|---|---|---|---|
| Agent page - Viewer, no Session limits tab — Light | `1624169417:21` | 17 | 7 × #FFFFFF -> --card (#FFFFFF); 5 × #F5F2EC -> --muted (#E7EEEA); 4 × #F5F2EC -> --secondary (#E7EEEA); 1 × #E5E0D8 -> --input (#DCE5E2) | [picture](linked-view-light.png) |
| Agent page - Viewer, no Session limits tab — Dark | `1624169417:346` | 17 | 7 × #292623 -> --card (#172422); 5 × #37322F -> --muted (#223330); 4 × #37322F -> --secondary (#223330); 1 × #443F3B -> --input (#2E403D) | [picture](linked-view-dark.png) |
| Agent page - Session limits, company default only — Light | `1624169417:670` | 16 | 5 × #FFFFFF -> --card (#FFFFFF); 6 × #F5F2EC -> --muted (#E7EEEA); 1 × #F5F2EC -> --secondary (#E7EEEA); 4 × #E5E0D8 -> --input (#DCE5E2) | [picture](linked-default-light.png) |
| Agent page - Session limits, company default only — Dark | `1624169417:979` | 16 | 5 × #292623 -> --card (#172422); 6 × #37322F -> --muted (#223330); 1 × #37322F -> --secondary (#223330); 4 × #443F3B -> --input (#2E403D) | [picture](linked-default-dark.png) |

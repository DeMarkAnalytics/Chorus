# Agents design: two viewer frames moved to the Archive page (Chorus task 43534beb)

Not for merge. Evidence for the task "Agents design: take out the two screens that nobody can reach any more".

Design document "Agents" (`c0fa545a-f48f-4805-b2a8-4192a8213790`), 2027-01-01.

| | Revision | Version | SHA-256 of the saved file |
|---|---|---|---|
| Before | `b81a0173-82fe-4bfe-ac61-687a10c265bc` | 18 | `31291a1dd37ca13aeace89943227e5ea619ab5dd01e3a27498c39575232c494d` |
| After | `bbf2e952-c326-4c51-a777-48e57dfb4d98` | 19 | `977d2481a15f9d06131964a0e8be8737d7d05308338a8aeb7d9ef18f56178ae8` |

## What changed

- `1624169417:21` "Agent page - Viewer, no Session limits tab — Light" and `1624169417:346` "… — Dark" moved from the page "Agents"
  to the page "Archive". Same IDs, same places (3080, 8235 and 4620, 8235), same size, same 325 and 324 layers.
- One new note on "Archive", 100 px above them: `974345842:21` "NOTE Archived Agents frames (2027-01-01)", 8 layers.

## Pictures (drawn from the saved file after the change)

| File | What it shows |
|---|---|
| `archive-new-block.png` | The note and the two moved frames at their places on "Archive" |
| `note.png` | The note at 2x |
| `archive-page-after.png` | The whole page "Archive": the earlier archive block on the left, the new block on the right |
| `agents-page-before.png`, `agents-page-after.png` | The whole page "Agents" before and after. The place of the two frames is empty now; no other frame moved |

## Comparison of the saved file before and after

- `layer-comparison.txt`: every layer of both files, everything a layer stores. The two moved frames differ only in the page they
  are on. The 86 other top-level layers (13,958 layers) have no difference. The 38 settings are the same.
- `picture-comparison.json`: all 85 visible top-level layers drawn from both files are equal in every pixel (the 86th is a hidden
  note that draws nothing). A control pair (Light against Dark) differs, so the comparison can fail.

Two things the editor wrote by itself at the save, which are not design changes and are listed in `layer-comparison.txt`:

1. In four "kbd: K" layers (one in each of the two moved frames and one in each "company default only" frame) the stored copy of
   the layer's two color links is written in another order. The links are the same.
2. On the page "Icons" the components `lucide/folder` and `lucide/folder-x` changed places in the page's list (the sort key of
   `lucide/folder` went from `!g` to `!`). Their positions on the canvas are the same, and they do not overlap.

# Agents frames in `docs/design.pen`: each frame next to the built page

Not for merge. Evidence for the commit that adds the sixteen Agents frames to
`docs/design.pen` on the `agent-dashboard-upstream` branch (commit `9f8f7a54`).

Each picture has the built page on the left and a render of the frame on the right.

| Frame | Light | Dark |
|---|---|---|
| Agents dashboard, list view | `agg0137.png` | `agg0427.png` |
| Agents dashboard, grid view | `agg0290.png` | `agg0580.png` |
| Agents list: long text by table width (sheet) | `alo10194.png` | `alo20194.png` |
| Agent page, Sessions tab with usage | `aguL0304.png` | `aguD0304.png` |
| Agent page, Capabilities tab | `agentPageCapLight.png` | `agentPageCapDark.png` |
| Agent page, Session limits tab | `agentPageSesLight.png` | `agentPageSesDark.png` |
| Agent capability inventory states (sheet) | `capInv061.png` | `capInv123.png` |
| Session limit bar states (sheet) | `slbL0000.png` | `slbD0000.png` |

## How the pictures were made

- Built page: `next build` and `next start` of the branch head `064c5c00`, a throwaway
  database with sample data (six agents, three people, two projects), Chrome at
  1440 px wide. Light and Dark come from the same page load.
- Frame: the frame from `docs/design.pen`, drawn by a headless design renderer.
- The frames were traced from the page's DOM (position, size, text, colour, icon of
  each element), so they use fixed positions, not auto-layout.

## Read this before comparing

- **Font.** The app uses the system font stack; the design file uses IBM Plex Sans.
  The screenshots were taken with IBM Plex Sans set as the system UI font, so text
  widths agree. On another machine the page shows that machine's system font.
- **Logo and avatar.** The frame draws the logo as a rounded square in the primary
  colour and the avatar as initials, as other frames in the file do.
- **Tooltip arrow.** The small arrow of the limit-marker tooltip is not drawn.
- **Sheets.** Three designs are sheets of page parts with short captions. Their left
  side is a collage: a screenshot of each part, placed where the frame has it. The
  captions exist only in the frame.
- Positions and sizes in the frames are whole pixels, so text and edges can sit up to
  one pixel off.
- The pulsing halo of the green "agents online" dot is an animation and is left out.

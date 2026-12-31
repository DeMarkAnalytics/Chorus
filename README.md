# Agents frames in `docs/design.pen`: each frame next to the built page

Not for merge. Evidence for the sixteen Agents frames in `docs/design.pen` on the
`agent-dashboard-upstream` branch, at commit `9058629d2`.

Each picture has the built page on the left and the frame on the right.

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

- Built page: `next build` and `next start` of the branch at `60f9d41fb` (the two
  commits after it change no page), a throwaway database with sample data (six
  agents, three people, two projects), Chrome at 1440 px wide. Light and Dark come
  from the same page load.
- Frame: the frame from `docs/design.pen`, converted for OpenPencil and opened in
  an OpenPencil document. The picture is OpenPencil's own drawing of the frame. The
  export from the OpenPencil editor and the drawing by its headless renderer are the
  same pixel for pixel, for all sixteen frames.
- **Pencil itself was not used.** The frames were not opened in Pencil.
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
- **The two new texts.** The note "For display only: Chorus does not pause or stop an
  agent that reaches these limits." is in the state card of the three agent page
  designs, above the cards of the Session limits tab, and in the two state cards of
  the session limit sheet. "source unknown" is beside the skill `triage` in the
  Capabilities tab design and in the search state of the capability sheet.

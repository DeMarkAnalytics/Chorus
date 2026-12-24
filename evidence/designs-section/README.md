# Designs section on the proposal page: screenshots and page-load checks (not for merge)

Taken from a production build (`next build` + `next start`) of `2c91c52f` (with `demark/main` at `9370d8f8` merged in), against a throwaway local database.
The first set came from `049bbf63` (commit `6af08c1f` of this branch); the measurements in `shots.json` are the same in both.
No OpenPencil server runs here: the linked designs are frame links with a stored snapshot image, and the
"You have not linked a design token yet" box shows because the local user has no token.

- `desktop-*`, `mobile390-*`, `mobile320-*`: Light and Dark, open and closed. `*-page-*` are whole pages.
- `shots.json`: measured for every image: header height, preview sizes, the order of the cards in the main
  column, and whether the page scrolls sideways.
- `load.json`: real page loads in Chrome for eight proposals: the first state and number in the server's
  response, every state the header showed from its first frame, every CSS animation that started, and every
  design request.
- `interact.json`: real clicks: unlink, close, reload, "No design needed", Undo.
- `back.json`: the browser's Back button after an unlink, with the list request slowed: the header's first number
  is the one the page brought, and it is the current one.
- `inflight.json`: an unlink slowed to four seconds while the section is closed and opened again, once after and
  once inside the closing animation: the reopened list and the header end on the new number.
- `scripts/`: the scripts that produced them. `reset.mjs` puts the seeded proposals back after `interact.mjs` or `back.mjs`.

# Designs section on the proposal page: screenshots and page-load checks (not for merge)

Taken from a production build (`next build` + `next start`) of `049bbf63`, against a throwaway local database.
No OpenPencil server runs here: the linked designs are frame links with a stored snapshot image, and the
"You have not linked a design token yet" box shows because the local user has no token.

- `desktop-*`, `mobile390-*`, `mobile320-*`: Light and Dark, open and closed. `*-page-*` are whole pages.
- `shots.json`: measured for every image: header height, preview sizes, the order of the cards in the main
  column, and whether the page scrolls sideways.
- `load.json`: real page loads in Chrome for eight proposals: the first state and number in the server's
  response, every state the header showed from its first frame, every CSS animation that started, and every
  design request.
- `interact.json`: real clicks: unlink, close, reload, "No design needed", Undo.
- `scripts/`: the scripts that produced them.

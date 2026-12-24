# Screenshots for Chorus#181 (not for merge)

Taken from a production build of the PR head `e29a1574` (`next build` + `next start`), with a throwaway database
and the fake design provider (`DESIGN_PLUGIN_FAKE=1`). Light and Dark, desktop (1440 wide) and mobile (390 wide).

- `sheets/`: one sheet per screen and theme.
- `shots/`: every screenshot at full size. The name ends in `<theme>-<size>`.
- `scripts/`: the login, seed and screenshot scripts.

Two replies were replaced in the browser for the dialog's "saving" and "failed" states; the scripts say where.
The "You have not linked a design token yet" box on the Designs card is existing behaviour for a person with no token.

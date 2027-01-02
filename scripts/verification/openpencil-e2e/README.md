# OpenPencil end-to-end check

Runs the whole design loop between Chorus and a throwaway OpenPencil server. Run it before upgrading
OpenPencil and after changing the OpenPencil plugin, its renderer or `chorus design-tab`.

It starts both servers with their own databases and storage, creates every account and key, and uses
only the public APIs, MCP and a real browser. OpenPencil is served over HTTPS with a certificate from
a private authority. Never point it at a shared server.

## Run it

You need Docker, `openssl`, Chrome, `certutil` (`libnss3-tools`) on Linux, and the design-tab packages:

```sh
npm install --prefix "$HOME/.chorus/design-tab" --save-exact playwright-core@1.66.0 @open-pencil/core@0.19.0
```

From the repository root, after `pnpm install`:

```sh
node scripts/verification/openpencil-e2e/run.mjs up      # start, create accounts
node scripts/verification/openpencil-e2e/run.mjs check     # about 2 minutes, can be repeated
node scripts/verification/openpencil-e2e/run.mjs pictures  # about 4 minutes, see "The picture check"
node scripts/verification/openpencil-e2e/run.mjs down      # remove containers, data and secrets
```

`check` prints one PASS or FAIL line per result, exits 1 on any failure, and writes screenshots,
`results.json` and the approved code and tokens to `openpencil-e2e-results/`.

| Variable | Default | Use |
|---|---|---|
| `OPENPENCIL_VERSION` | the renderer's version | Server version to test. Set it for `up`. |
| `CHORUS_IMAGE` | built from this checkout | Reuse an image instead of building one. |
| `E2E_HOST` | Docker's bridge address on Linux | Address the containers publish on. With Docker Desktop or rootless Docker, set it to an address of the machine. On `127.0.0.1` or `localhost` the preview check always fails, because Chrome lets OpenPencil's service worker answer the frame there. Anyone who can reach the address can sign up and read the test mail. |
| `E2E_PORT` | `18840` | First of four consecutive ports. |
| `E2E_SUFFIX` | none | Added to `chorus-openpencil-e2e` to name the containers and the directory in `~/.cache` that holds the secrets. |
| `E2E_OUT` | `openpencil-e2e-results` | Where results go. |

To test an OpenPencil upgrade, first set the new version in these places. `up` then starts that server.

- Every `@open-pencil` package in `packages/openpencil-render`.
- `@open-pencil/core` in `~/.chorus/design-tab`.
- The install command in `cli/design-tab/browser.mjs`, `cli/design-tab/openpencil.mjs` and in
  every develop and proposal skill (`grep -rl "@open-pencil/core@"`), which users copy.

The accounts' OpenPencil tokens last a day. After that, run `down` and `up` again.

## What it checks

1. The designer stores its token only while it has `design:admin`, then works with `design:write`.
2. The designer creates a design from a proposal, opens its tab, edits and saves. Then a person draws in
   the same document while the designer edits. `design-tab save` compares the saved file with the
   agent's tab both times. The design has an image, a variant set, an instance, a variable
   and a comment.
3. The designer links one frame and the person links another with the picker. The preview in Chorus
   follows an edit that isn't saved yet.
4. The designer makes a last edit and saves. Another agent submits straight away. The pin has that edit
   and that save's time. The edit includes the variable's value.
5. The check before an approval finds the submitted designs unchanged and draws nothing. The approval
   stores the approved pictures itself, as copies of the checked ones, and a build agent reads the
   pinned image, tokens and code.
6. A pin taken while an edit is unsaved shows the earlier design and time. After that edit is saved,
   the check finds the design changed: an approval without a confirmation is refused with
   `DESIGN_CHANGED`, and with the confirmation the changed picture becomes the approved one.
7. With OpenPencil stopped, a proposal can still be submitted and approved. The submission records the
   failure, and the approval approves the last stored picture.
   The agent's tab reconnects when the server returns.
8. An agent without `design:write` can't link, snapshot or open a session, and no response to an agent
   that the check records contains a token or share secret.

Look at the screenshots too. `5-last-edit-and-pin.png` and `7-unsaved-edit-and-pin.png` show steps 4
and 6 side by side.

## The picture check

Chorus tells a changed design from an unchanged one by comparing the bytes of two pictures. That only
works if OpenPencil draws a design that nobody edited the same way every time. `pictures` checks it for
the server version under test. It builds a document of 30 frames with text in the document's own fonts
and 5 frames with a line of Chinese, Japanese and Korean text, and draws every frame and the page again
after each of these saves:

- a save after a layer was renamed,
- two saves with a text changed and changed back,
- a save by a person's browser after a frame was moved away and back.

The pictures of the 30 frames must be identical each time. As a control it then edits one frame: that
frame and the page must differ, and no other of the 30. It prints the time to draw and store all
pictures of each round and writes `pictures.json`. Run it after an OpenPencil upgrade and after a change
to the renderer: if it fails, approvals would ask for a confirmation of designs that nobody changed.

### Text in a fallback font

The 5 other frames and the page are counted and reported in `NOTE` lines. They never fail the run,
because their pictures can differ although nobody edited them:

- No font of the document has these characters, so the browser takes a fallback font for each of them.
  Which one it takes for a character that several fallback fonts have is not the same in every
  browser session.
- The browser that saves writes the shape of every character into the file. The renderer has no font
  for these characters and draws the stored shapes.
- So a save by another browser can store another shape for such a character. A browser that saves
  before it has its fallback fonts stores a "no glyph" box for each of these characters, and the right
  shapes with its next save.

A file that is not saved again is always drawn the same way. Another shape or boxes were seen in 1 of
14 saves by a second browser; the trigger is not known. For Chorus this means:

- Usual effect: when such a save comes between the submission and the approval, the check reports the
  design as changed, and the approver is asked to confirm it once more than needed.
- Rare effect: if the submitted version and the current version both store such text as boxes, an
  edit inside that text can give the same picture, and the check then reports the design as unchanged.
- An approver who confirms while the text is stored as boxes approves a picture with boxes. Saving
  the design again and checking again gives a new picture, if that save stores the real shapes.

Chorus does not detect the boxes and has no tolerance for small differences: a tolerance could hide a
real edit, and the cause is in the design editor.

## Known limits

- One open tab saves for everyone in a document. The check makes that the person's tab while it's
  open, so the save during it waits about a minute. The first save after the person leaves can wait
  about 30 seconds.
- The design is small. It doesn't cover large pages or long frame lists.

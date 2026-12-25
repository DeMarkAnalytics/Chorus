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
node scripts/verification/openpencil-e2e/run.mjs check   # about 2 minutes, can be repeated
node scripts/verification/openpencil-e2e/run.mjs down    # remove containers, data and secrets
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
5. After approval, a build agent reads the pinned image, tokens and code.
6. A pin taken while an edit is unsaved shows the earlier design and time.
7. With OpenPencil stopped, a proposal can still be submitted and approved, and records the failure.
   The agent's tab reconnects when the server returns.
8. An agent without `design:write` can't link, snapshot or open a session, and no response to an agent
   that the check records contains a token or share secret.

Look at the screenshots too. `5-last-edit-and-pin.png` and `7-unsaved-edit-and-pin.png` show steps 4
and 6 side by side.

## Known limits

- One open tab saves for everyone in a document. The check makes that the person's tab while it's
  open, so the save during it waits about a minute. The first save after the person leaves can wait
  about 30 seconds.
- The design is small. It doesn't cover large pages or long frame lists.

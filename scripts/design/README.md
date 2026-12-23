# Design conversion

Moves `docs/design.pen` (Pencil) into OpenPencil: one `.fig` per area, plus a UI Kit that the areas use as a library.
After the move, `export.mjs` copies the OpenPencil documents back into the repo at each release.
These scripts have their own dependencies, so nothing here reaches the app:

```sh
npm ci --prefix scripts/design --ignore-scripts
```

## Convert

```sh
node scripts/design/convert.mjs --out <folder>
```

Writes `<area>.fig` for each area, `ui-kit.library.json` (the kit version to publish) and `mapping.json` (which document
and frame each Pencil ID went to). It never writes to the design file. A rerun on the same input gives the same IDs and
the same kit version. The kit is built first, because each area is linked to one exact
version of it.

| Option | Default | |
|---|---|---|
| `--pen` | `docs/design.pen` | The file to convert. |
| `--map` | `scripts/design/frame-map.json` | Where each frame goes. |
| `--previous-revision` | none | The kit version now on the server, when publishing a newer one. |
| `--jobs` | up to 5 | How many areas to convert at once. |

It needs the network, for icons and Google fonts. It stops when:

- a top-level item is missing from the map, a component is outside the kit, or two kit components share a name;
- a layer sets a theme other than Mode (Light or Dark), because only Mode is kept;
- the text of a note is lost, or a variable changes color;
- an instance or variable does not point at the kit, or a screen replaced what is inside a kit component;
- an image, icon or font can't be loaded and is not listed under `knownGaps`. That includes images outside the design
  file's folder or on the web, and any named icon that came out empty.

### Frame map

```json
{
  "areas": { "ui-kit": "UI Kit", "tasks": "Tasks" },
  "knownGaps": { "fonts": ["SF Pro"], "images": [], "icons": [] },
  "frames": { "<Pencil ID>": { "name": "Task list", "area": "tasks", "action": "move" } }
}
```

`action` is `move` or `archive`. Archived frames are left out. Every top-level item needs an entry, notes and components
included.

## Upload

```sh
node scripts/design/upload.mjs --from <folder> --server <url> --workspace <id> --token-file <file>
```

Saves each document, publishes the kit, and adds the new addresses to `mapping.json`. The token is a personal access
token, alone in a file only you can read (`chmod 600`). It is sent only over HTTPS or to `127.0.0.1`, and only to the
address in `--server`. For a server with a
private certificate authority, set `NODE_EXTRA_CA_CERTS=<ca.pem>`.

It refuses to save over a document that already has a saved version. `--replace` allows that, **and discards what people
changed there since**.

## Export

```sh
node scripts/design/export.mjs --token-file <file>
```

Copies each document listed in `docs/design/documents.json` into that folder as a `.fig` file. The release steps say
when to run it and whose token to use (`.claude/skills/release/SKILL.md`, step 4.1).

- A document whose saved version is the one already copied is skipped.
- Each new copy is recorded in the list, with its revision and the day (UTC), as soon as it is written. A run that
  stops halfway can be run again.
- It ends by printing what to put in the release notes. `--notes` prints only that, without asking the server.
- `--list <file>` reads another list and writes beside it, for a rehearsal against another server.
- It says the server "can't be reached" only when nothing answers there, the name lookup failed for now, or the
  server answers with an error of its own. Those are worth trying again later. A host name that doesn't exist, or a
  certificate this machine doesn't trust, is "can't be used", with the reason after it.

The token file and `NODE_EXTRA_CA_CERTS` are as for the upload; read access is enough.

## Archive check

`docs/design.pen` must stay as it was when the design moved. `__tests__/archive.test.mjs` compares it with
`docs/design.pen.sha256`; `docs/design/README.md` says when that checksum may change.

## OpenPencil version

`package.json` pins one exact version, and the server must run the same one. The `overrides` pin the packages OpenPencil
itself installs; without them npm mixes in nightlies. Change both together. Before 0.19, taking a kit update could leave
a document that can't be saved ([open-pencil#2773](https://github.com/open-pencil/open-pencil/issues/2773)).

## Tests

`pnpm test scripts/design`. Without the `npm ci` above, only the tests that need no OpenPencil run; CI always runs all of
them.

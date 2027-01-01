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

It repairs what OpenPencil would read differently from what the design says:

- a `line` layer, which its reader takes for an empty frame, becomes a line;
- text marked `underline` or `strikethrough` is drawn that way;
- a character no font has, such as ▸ ▾ ◉, is drawn in Cascadia Code, which doesn't make the line taller;
- a layer that fills a frame along the axis the frame takes from its children gets the size of its content, not 100 px;
- a row with `space_between` and a gap keeps the gap when one child fills the row;
- a layer stretched across a frame that takes that size from its other children follows them, not a stale size. A frame
  inside an instance is left as its component has it;
- a border inside a frame that the frame's own layers cover is shown again. OpenPencil draws a frame's border under its
  layers. A frame with auto layout counts the border in its padding, so its layers start inside it, as with a CSS
  border; a frame that fits its content grows by the border. A frame that this uncovers nothing of, because its layers
  are placed by hand, goes back to how it was. Where a whole side is still covered, in a frame without auto layout or
  one whose layers keep their size, the border moves to a layer named `Border` on top. So does a side that was
  covered whole and is covered as far as before, where a frame that fits its content only grew past the layer placed
  by hand over it. A side covered only in part stays as it is.

It needs the network, for icons and Google fonts. It stops when:

- a top-level item is missing from the map, a component is outside the kit, or two kit components share a name;
- a layer sets a theme other than Mode (Light or Dark), because only Mode is kept;
- the text of a note is lost, or a variable changes color;
- an instance or variable does not point at the kit, or a screen replaced what is inside a kit component;
- an image, icon or font can't be loaded and is not listed under `knownGaps`. That includes images outside the design
  file's folder or on the web, and any named icon that came out empty;
- a character is in no font, the symbol font included, and is not listed under `knownGaps.characters`;
- a `line`, text marked `underline` or `strikethrough`, or a covered border is inside a component or an instance, where
  the repair would miss the copies;
- a text is marked both `underline` and `strikethrough`, of which OpenPencil draws one;
- a whole side of a border is still under the frame's own layers in a written file.

### Frame map

```json
{
  "areas": { "ui-kit": "UI Kit", "tasks": "Tasks" },
  "knownGaps": { "fonts": ["SF Pro"], "images": [], "icons": [], "characters": [] },
  "frames": { "<Pencil ID>": { "name": "Task list", "area": "tasks", "action": "move" } }
}
```

`action` is `move` or `archive`. Archived frames are left out. Every top-level item needs an entry, notes and components
included.

Since the move, each moved frame also has `documentId` and `frameId`, which record where it went
(`docs/design/README.md` gives the address format). The convert script does not read them.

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
node scripts/design/export.mjs --server <url> --token-file <file>
```

Copies each document listed in `docs/design/documents.json` from the OpenPencil server at `--server` into that folder
as a `.fig` file. The list names no server, because the repository is public. The release steps say when to run it and
whose token to use (`.claude/skills/release/SKILL.md`, step 4.1).

- A document whose saved version is the one already copied is skipped, without downloading it.
- A document with a new version is downloaded and compared with the copy in the folder. When the design is the same,
  the copy stays as it is: opening a document in a browser can save a new version that changes nothing. These
  differences don't count: the order of a layer's plugin data, which the editor changes by itself, the preview
  picture, `meta.json`, which holds the preview's size and the document's name, and the version of the file format.
  Anything else does.
- The editor stores the server's address in a document that uses a library: the `location` of each entry in the library
  record (`enabledLibraries`, in the plugin data of the document's root layer). The export takes `location` out before it
  compares or writes anything, and changes nothing else. So the entry is in no copy, and it never counts as a change. If
  it can't be taken out without another change, the export stops.
- Before a copy is written, it is unpacked and searched for the host name in `--server`, also in base64 and in archives
  inside it. If the name is still there, in a layer's text for example, the export stops and does not write that copy.
  The error names the document and the place, such as `layer 12:34, textData.characters`, but not the address. Have a
  designer take it out of the document, then run the export again. Copies written before the stop stay, and each of
  them passed the same search. Text drawn in a picture is not found, and neither is any other name the server has.
- When the last copy can't be read, the document is copied, and its line in the output says why. When the downloaded
  version can't be read, the export stops.
- Each new copy is recorded in the list, with its revision and the day (UTC), as soon as it is written. A run that
  stops halfway can be run again.
- `documents.json` records, for each document:
  - `revisionId`: the newest version known to have the design in the copy. For a document skipped because its design is
    the same, this becomes the new version, so the next export doesn't download it again.
  - `copiedAt`: the day the file was last written. A skipped document keeps its day, and so do the release notes.
  - While a copy is being replaced, `revisionId` is `null`. If a run stops there, the next one copies the document
    without comparing.
- A list with a key the export doesn't know, in the list or in a document's entry, is refused, because the key could
  hold a server's address.
- It prints `Copying from <url>` before it sends the token, and sends it only to that address. The line shows the
  scheme, host and port the export read from `--server`, without a path, and without the port when it is the default
  one. An address with a user name or password in it is refused.
- It ends by printing what to put in the release notes. `--notes` prints only that. It asks no server, so it needs
  neither `--server` nor `--token-file`.
- `--list <file>` reads another list and writes beside it, for a rehearsal against another server.
- It says the server "can't be reached" only when nothing answers there, the connection closes, the name lookup
  failed for now, or the server answers with a 5xx status. Those are worth trying again later. Anything else, such as
  a host name that doesn't exist, a certificate this machine doesn't trust or a 404, is "can't be used", with the
  reason after it.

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

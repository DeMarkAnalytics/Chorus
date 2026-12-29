import { isDeepStrictEqual } from "node:util";

import { parseFigBuffer, readZipDirectory, zipEntryContents } from "@open-pencil/fig";
import { loadFigDataDecompressor } from "@open-pencil/kiwi/fig/container";

// The records are compared decoded. The preview is drawn from them; meta.json has its size and the document's name.
const NOT_COMPARED = new Set(["canvas.fig", "thumbnail.png", "meta.json"]);

// The editor reorders a layer's plugin data when it saves. Grouped, only the order within one key counts: the first wins.
const pluginKey = ({ pluginID, key }) => `${pluginID}\0${key}`;

/** Everything in a .fig that is the design. Throws when any of it can't be read. */
function designIn(file) {
  // A Buffer, which readFile gives, never equals a Uint8Array with the same bytes.
  const bytes = new Uint8Array(file);
  const entries = readZipDirectory(bytes);
  if (!entries) throw new Error("not a .fig archive");
  const { nodeChanges, blobs, kind } = parseFigBuffer(bytes.buffer);
  const files = entries.filter(({ name }) => !NOT_COMPARED.has(name));
  return {
    kind,
    layers: nodeChanges.map((layer) => (layer.pluginData ? { ...layer, pluginData: Object.groupBy(layer.pluginData, pluginKey) } : layer)),
    blobs,
    files: new Map(files.map((entry) => [entry.name, zipEntryContents(bytes, entry)])),
  };
}

/**
 * Whether two .fig files hold the same design, for the bytes of each. Only the order of a layer's plugin data, the
 * preview, meta.json and the file format's version may differ; anything else counts as a change. Throws when either file can't be read.
 */
export async function sameDesign(copy, saved) {
  await loadFigDataDecompressor();
  const read = (bytes, name) => {
    try {
      return designIn(bytes);
    } catch (error) {
      throw new Error(`${name} can't be read`, { cause: error });
    }
  };
  return isDeepStrictEqual(read(copy, "the copy in the repo"), read(saved, "the saved version"));
}

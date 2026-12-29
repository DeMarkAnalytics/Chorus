import { isDeepStrictEqual } from "node:util";

import { parseFigBuffer, readZipDirectory, zipEntryContents } from "@open-pencil/fig";
import { loadFigDataDecompressor } from "@open-pencil/kiwi/fig/container";

// The records are compared decoded. The preview is drawn from them, and meta.json describes that preview.
const NOT_COMPARED = new Set(["canvas.fig", "thumbnail.png", "meta.json"]);

const pluginKey = ({ pluginID, key }) => `${pluginID}\0${key}`;

/** The editor reorders this list when it saves. Entries with the same key stay in order: the first one counts. */
const inKeyOrder = (pluginData) =>
  pluginData.toSorted((a, b) => (pluginKey(a) < pluginKey(b) ? -1 : Number(pluginKey(a) > pluginKey(b))));

/** Everything in a .fig that is the design. Throws when any of it can't be read. */
function designIn(bytes) {
  const entries = readZipDirectory(bytes);
  if (!entries) throw new Error("not a .fig archive");
  const { nodeChanges, blobs, kind } = parseFigBuffer(new Uint8Array(bytes).buffer);
  const files = entries.filter(({ name }) => !NOT_COMPARED.has(name));
  return {
    kind,
    layers: nodeChanges.map((layer) => (layer.pluginData ? { ...layer, pluginData: inKeyOrder(layer.pluginData) } : layer)),
    blobs,
    files: new Map(files.map((entry) => [entry.name, zipEntryContents(bytes, entry)])),
  };
}

/**
 * Whether two .fig files hold the same design, for the bytes of each. Only the order of a layer's plugin data, the
 * preview and meta.json may differ; anything else counts as a change. Throws when either file can't be read.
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

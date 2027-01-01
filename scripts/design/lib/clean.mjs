// Keeps the address of the private OpenPencil server out of the copies, which are public.
import { domainToUnicode } from "node:url";

import { readStreamBytes, readZipDirectory, zipEntryContents, zipStream } from "@open-pencil/fig";
import {
  buildFigKiwi,
  decompressFigKiwiData,
  loadFigDataCompressor,
  loadFigDataDecompressor,
  parseFigKiwiChunks,
} from "@open-pencil/kiwi/fig/container";
import { parseFigKiwiContainer } from "@open-pencil/kiwi/fig/parse";
import { ByteBuffer, compileSchema, decodeBinarySchema } from "@open-pencil/kiwi/schema-runtime";

const CANVAS = "canvas.fig";

/** The files in a ZIP archive, unpacked, or none when it isn't one. */
function filesIn(bytes) {
  try {
    return (readZipDirectory(bytes) ?? []).map((entry) => ({ name: entry.name, data: zipEntryContents(bytes, entry), deflate: entry.method !== 0 }));
  } catch {
    // The package's error quotes the name of the file, which could hold the address.
    throw new Error("a file in it can't be unpacked");
  }
}

/** The files in a .fig and its records, all unpacked. Throws when any of it can't be read. */
async function unpack(bytes) {
  await loadFigDataDecompressor();
  const files = filesIn(bytes);
  if (files.length === 0) throw new Error("not a .fig archive");
  if (new Set(files.map(({ name }) => name)).size < files.length) throw new Error("two files in it have the same name");
  const canvas = files.find(({ name }) => name === CANVAS)?.data;
  // A third chunk would be lost when the file is written again.
  if (!canvas || parseFigKiwiChunks(canvas)?.length !== 2) throw new Error(`its ${CANVAS} can't be read`);
  const { schemaDeflated, dataRaw: records, version, kind } = parseFigKiwiContainer(canvas);
  const schema = decompressFigKiwiData(schemaDeflated);
  const codec = compileSchema(decodeBinarySchema(new ByteBuffer(schema)));
  return { files, schemaDeflated, schema, records, version, kind, codec, message: codec.decodeMessage(records) };
}

/** The value of a library record without the places its libraries were opened from, or as it was when it has none. */
function withoutLocations(value) {
  let libraries;
  try {
    libraries = JSON.parse(value);
  } catch {
    // The parser's error quotes the text, address included. `refuseServer` finds an address left here.
    return value;
  }
  const placed = (library) => library !== null && typeof library === "object" && "location" in library;
  if (!Array.isArray(libraries) || !libraries.some(placed)) return value;
  return JSON.stringify(libraries.map((library) => (placed(library) ? { ...library, location: undefined } : library)));
}

/**
 * A .fig without the `location` the editor stores in each library record, which holds the server's address. Everything
 * else in it stays as it was: a file without one is returned as it is, and one that can't be kept so is refused.
 */
export async function withoutLibraryLocations(bytes) {
  const { files, schemaDeflated, records, version, kind, codec, message } = await unpack(bytes);
  const stored = message.nodeChanges.flatMap((layer) => layer.pluginData ?? []);
  const changed = stored
    .filter(({ pluginID, key }) => pluginID === "open-pencil" && key === "enabledLibraries")
    .map((entry) => ({ entry, value: withoutLocations(entry.value) }))
    .filter(({ entry, value }) => value !== entry.value);
  if (changed.length === 0) return bytes;
  // The decoder drops what it doesn't know, and that would be missing from the copy.
  if (Buffer.compare(codec.encodeMessage(message), records) !== 0)
    throw new Error("the address in its library record can't be taken out without changing something else");
  for (const { entry, value } of changed) entry.value = value;
  const cleaned = buildFigKiwi(schemaDeflated, codec.encodeMessage(message), version, await loadFigDataCompressor(), kind);
  return readStreamBytes(zipStream(files.map((file) => (file.name === CANVAS ? { ...file, data: cleaned } : file))));
}

/** Whether bytes or a text hold the host name of `server`, in any case, also inside base64. */
function finder(server) {
  const { hostname } = new URL(server);
  const bare = hostname.replace(/^\[|\]$|\.$/g, "");
  const names = [bare, domainToUnicode(bare)].filter(Boolean);
  const holds = (text) => names.some((name) => text.toLowerCase().includes(name));
  return (data) => {
    const text = Buffer.from(data).toString();
    if (holds(text)) return true;
    // The kit keeps its published version as JSON with base64 in it. Letters just before base64 shift where it starts.
    // Not `{8,}`, which overflows the stack on a run of some megabytes, such as a picture.
    const runs = text.match(/[A-Za-z0-9+/]{8}[A-Za-z0-9+/]*/g) ?? [];
    return runs.some((run) => [0, 1, 2, 3].some((start) => holds(Buffer.from(run.slice(start), "base64").toString())));
  };
}

/** The names of the fields that lead to the first value `found` is true for, or null. */
function pathTo(value, found) {
  if (typeof value === "string" || value instanceof Uint8Array) return found(value) ? [] : null;
  if (value === null || typeof value !== "object") return null;
  for (const [name, inner] of Object.entries(value)) {
    const path = pathTo(inner, found);
    if (path) return Array.isArray(value) ? path : [name, ...path];
  }
  return null;
}

/** Throws when the host name of `server` is anywhere in an unpacked .fig. The error says where, but not the name. */
export async function refuseServer(bytes, server) {
  const found = finder(server);
  const { files, schema, records, message } = await unpack(bytes);
  const refuse = (place) => {
    throw new Error(`the address of the OpenPencil server is still in it: ${found(place) ? "in the name of a part of it" : place}`);
  };
  if (found(records)) {
    for (const layer of message.nodeChanges) {
      const path = pathTo(layer, found);
      if (path) refuse(`layer ${layer.guid?.sessionID}:${layer.guid?.localID}, ${path.join(".")}`);
    }
    refuse("in its records, outside the layers");
  }
  if (found(schema)) refuse("in its schema");
  // A picture can be an archive too: an imported Lottie animation is kept as its .lottie file.
  const holds = (data) => found(data) || filesIn(data).some((file) => holds(file.data));
  for (const { name, data } of files) if (holds(data)) refuse(`in the file ${name}`);
  // What no entry holds: the names of the files, comments, and bytes between them.
  if (found(bytes)) refuse("in the archive around its files");
}

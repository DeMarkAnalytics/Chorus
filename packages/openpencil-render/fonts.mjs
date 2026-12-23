import { readdir, readFile } from "node:fs/promises";
import {
  fontManager,
  installedPostScriptFace,
  loadInstalledFace,
  memoryFontReader,
  readInstalledFaces,
  sfntFont,
} from "@open-pencil/core/text";

const families = [
  {
    name: "ibm plex sans",
    postScriptPrefix: "ibmplexsans",
    directory: new URL("fonts/complete/woff2/", import.meta.resolve("@ibm/plex-sans/package.json")),
    extension: ".woff2",
  },
  {
    name: "ibm plex mono",
    postScriptPrefix: "ibmplexmono",
    directory: new URL("fonts/complete/woff2/", import.meta.resolve("@ibm/plex-mono/package.json")),
    extension: ".woff2",
  },
  {
    name: "geist mono",
    postScriptPrefix: "geistmono",
    directory: new URL("./", import.meta.resolve("geist/fonts/geist-mono/GeistMono-Regular.ttf")),
    extension: ".ttf",
  },
  {
    name: "geist",
    postScriptPrefix: "geist",
    directory: new URL("./", import.meta.resolve("geist/fonts/geist-sans/Geist-Regular.ttf")),
    extension: ".ttf",
  },
];

async function readFamily({ directory, extension }) {
  const names = (await readdir(directory)).filter((name) => name.endsWith(extension)).sort();
  const faces = await Promise.all(names.map(async (name) => {
    const bytes = await readFile(new URL(encodeURIComponent(name), directory));
    const buffer = await sfntFont(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    const data = new Uint8Array(buffer);
    return readInstalledFaces(memoryFontReader(data), ({ index }) => ({ data, index }));
  }));
  return faces.flat();
}

export function installFonts() {
  const loaded = new Map();
  const facesFor = (family) => {
    if (!loaded.has(family)) loaded.set(family, readFamily(family));
    return loaded.get(family);
  };

  // Node reads Inter from Core's bundled assets. Keep custom font lookups local too.
  fontManager.setOnlineFontProviders({ google: false, fontsource: false, bunny: false, fontshare: false });
  fontManager.setHostFontLoader(async (name, style) => {
    const family = families.find(({ name: installed }) => installed === name.toLowerCase());
    return family ? loadInstalledFace(await facesFor(family), name, style, async (face) => face) : null;
  });
  fontManager.setHostPostScriptLookup(async (name) => {
    const prefix = name.toLowerCase().split("-")[0];
    const family = families.find(({ postScriptPrefix }) => postScriptPrefix === prefix);
    return family ? installedPostScriptFace(await facesFor(family), name) : null;
  });
}

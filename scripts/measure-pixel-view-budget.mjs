import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const [isoBuild, flatBuild, publicDir] = process.argv.slice(2);
if (!isoBuild || !flatBuild || !publicDir) {
  process.stderr.write("Usage: node scripts/measure-pixel-view-budget.mjs <iso .next> <flat .next> <packaged public>\n");
  process.exit(1);
}

const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const bytes = (path) => statSync(path).size;

function dashboardJsBytes(build) {
  const { pages } = json(join(build, "app-build-manifest.json"));
  const route = [
    "/layout",
    "/(dashboard)/layout",
    "/(dashboard)/projects/[uuid]/layout",
    "/(dashboard)/projects/[uuid]/dashboard/page",
  ];
  const scripts = new Set(route.flatMap((entry) => pages[entry].filter((file) => file.endsWith(".js"))));
  return [...scripts].reduce((total, file) =>
    total + gzipSync(readFileSync(join(build, file)), { level: 9 }).length, 0);
}

const characterDir = join(publicDir, "iso/characters");
const propDir = join(publicDir, "iso/props");
const characters = json(join(characterDir, "characters.json"));
const sprites = json(join(propDir, "sprites.json"));
const atlasBytes = bytes(join(characterDir, characters.image)) + bytes(join(characterDir, characters.mask));
const manifestBytes = bytes(join(characterDir, "characters.json")) + bytes(join(propDir, "sprites.json"));
const frames = Object.values(sprites.props).flatMap((prop) => Object.entries(prop.frames));
const propBytes = (dpr) => {
  const files = new Set(frames.filter(([key]) => key.endsWith(`@${dpr}`)).map(([, frame]) => frame.src));
  if (!files.size) throw new Error(`No prop frames found for DPR ${dpr}`);
  return [...files].reduce((total, file) => total + bytes(join(propDir, file)), 0);
};
const prop1x = propBytes(1);
const prop2x = propBytes(2);
const isoJs = dashboardJsBytes(isoBuild);
const flatJs = dashboardJsBytes(flatBuild);

const report = {
  dashboardJsGzip: { iso: isoJs, flat: flatJs, added: isoJs - flatJs },
  spritePng: {
    sharedCharacterAtlas: atlasBytes,
    propsDpr1: prop1x,
    propsDpr2: prop2x,
    dpr1: atlasBytes + prop1x,
    dpr2: atlasBytes + prop2x,
    bothScales: atlasBytes + prop1x + prop2x,
  },
  manifestsUncompressed: manifestBytes,
};
process.stdout.write(JSON.stringify(report, null, 2) + "\n");

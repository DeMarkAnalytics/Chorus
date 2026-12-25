import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
const publicDir = process.argv[2];
const json = (p) => JSON.parse(readFileSync(p, "utf8"));
const bytes = (p) => statSync(p).size;
const characterDir = join(publicDir, "iso/characters");
const propDir = join(publicDir, "iso/props");
const characters = json(join(characterDir, "characters.json"));
const sprites = json(join(propDir, "sprites.json"));
const atlasBytes = bytes(join(characterDir, characters.image)) + bytes(join(characterDir, characters.mask));
const manifestBytes = bytes(join(characterDir, "characters.json")) + bytes(join(propDir, "sprites.json"));
const frames = Object.values(sprites.props).flatMap((prop) => Object.entries(prop.frames));
const propBytes = (dpr) => {
  const files = new Set(frames.filter(([key]) => key.endsWith(`@${dpr}`)).map(([, frame]) => frame.src));
  return [...files].reduce((n, f) => n + bytes(join(propDir, f)), 0);
};
const p1 = propBytes(1), p2 = propBytes(2);
console.log(JSON.stringify({ atlasBytes, manifestBytes, prop1x: p1, prop2x: p2, dpr1: atlasBytes + p1, dpr2: atlasBytes + p2, cold: atlasBytes + p1 + p2, coldWithManifests: atlasBytes + p1 + p2 + manifestBytes }));

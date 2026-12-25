// An animation of the waiting area, library and corridors from the canvas frames record.mjs saved.
// usage: node anim.mjs <framesDir> <out.webp> <fromFrame> <toFrame> <everyMs> <speed>
import { readdirSync } from "node:fs";
import { sharp } from "./lib.mjs";
const [dir, out, from, to, every, speed] = process.argv.slice(2);
const files = readdirSync(dir).sort().slice(Number(from), Number(to));
const crop = { left: 430, top: 170, width: 740, height: 460 };
const frames = await Promise.all(files.map((f) => sharp(`${dir}/${f}`).extract(crop).png().toBuffer()));
const delay = Math.round(Number(every) / Number(speed));
await sharp(frames, { join: { animated: true } }).webp({ quality: 60, effort: 4, delay: frames.map(() => delay), loop: 0 }).toFile(out);
console.log(files.length, "frames", delay, "ms each");

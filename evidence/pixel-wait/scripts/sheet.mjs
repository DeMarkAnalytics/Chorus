// A contact sheet of the captures of one size, to pick a moment by eye.
import { readdirSync } from "node:fs";
import { sharp } from "./lib.mjs";
const [dir, out, cols = "4", left = "0", top = "0", width = "0", height = "0", scale = "1"] = process.argv.slice(2);
const files = readdirSync(dir).filter((f) => f.endsWith(".png")).sort();
const meta = await sharp(`${dir}/${files[0]}`).metadata();
const crop = { left: +left, top: +top, width: +width || meta.width, height: +height || meta.height };
const w = Math.round(crop.width * +scale), h = Math.round(crop.height * +scale);
const tiles = await Promise.all(files.map(async (f, i) => {
  const label = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="80" height="22"><rect width="80" height="22" fill="#000"/><text x="6" y="16" font-family="DejaVu Sans" font-size="14" fill="#fff">${f.replace(".png", "")}</text></svg>`);
  const input = await sharp(`${dir}/${f}`).extract(crop).resize({ width: w }).flatten({ background: "#FAF8F4" }).composite([{ input: label, left: 0, top: 0 }]).png().toBuffer();
  return { input, left: (i % +cols) * w, top: Math.floor(i / +cols) * h };
}));
await sharp({ create: { width: +cols * w, height: Math.ceil(files.length / +cols) * h, channels: 3, background: "#FAF8F4" } }).composite(tiles).png().toFile(out);
console.log(files.length, "tiles", w, h);

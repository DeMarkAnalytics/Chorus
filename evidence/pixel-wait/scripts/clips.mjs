// Before/after animations of the clips whose frame count changed, and the new seated clip, cut from the atlases.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "/home/dev/worktrees/pixel-wait/node_modules/.pnpm/sharp@0.35.5_@types+node@22.19.8/node_modules/sharp/dist/index.cjs";

const [oldDir, newDir, outDir] = process.argv.slice(2);
const load = async (dir) => {
  const json = JSON.parse(readFileSync(join(dir, "characters.json"), "utf8"));
  const { data, info } = await sharp(join(dir, json.image)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { json, data, info };
};
const PAPER = { r: 250, g: 248, b: 244, alpha: 1 };
const cell = async (sheet, clip, view, i) => {
  const [x, y] = sheet.json.clips[clip].frames[view][i];
  const { w, h } = sheet.json.frameSize;
  return sharp(sheet.data, { raw: sheet.info }).extract({ left: x, top: y, width: w, height: h }).png().toBuffer();
};
const label = (text, w) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="28"><text x="${w / 2}" y="20" font-family="DejaVu Sans, sans-serif" font-size="15" fill="#2C2C2C" text-anchor="middle">${text}</text></svg>`);
const gcd = (a, b) => (b ? gcd(b, a % b) : a);

const before = await load(oldDir);
const after = await load(newDir);
const { w, h } = after.json.frameSize;

// Side by side over one loop: each side shows the frame it would show at that moment.
for (const [clip, period] of [["idle-wait", 1.5], ["type", 1], ["read", 1]]) {
  for (const view of ["S", "SE"]) {
    const a = before.json.clips[clip].frames[view].length;
    const b = after.json.clips[clip].frames[view].length;
    const steps = (a * b) / gcd(a, b);
    const frames = [];
    for (let s = 0; s < steps; s++) {
      const left = await cell(before, clip, view, Math.floor((s * a) / steps));
      const right = await cell(after, clip, view, Math.floor((s * b) / steps));
      frames.push(await sharp({ create: { width: 2 * w, height: h + 28, channels: 4, background: PAPER } })
        .composite([
          { input: label(`${clip} ${view}: before, ${a} frames`, w), left: 0, top: 0 },
          { input: label(`after, ${b} frames`, w), left: w, top: 0 },
          { input: left, left: 0, top: 28 },
          { input: right, left: w, top: 28 },
        ]).png().toBuffer());
    }
    const delay = Math.round((period * 1000) / steps);
    await sharp(frames, { join: { animated: true } }).gif({ delay: frames.map(() => delay), loop: 0 }).toFile(join(outDir, `clip-${clip}-${view}.gif`));
    console.log(`clip-${clip}-${view}.gif`, a, b, steps, `${delay} ms`);
  }
}

// The new seated clip in its five views.
{
  const views = after.json.views;
  const n = after.json.clips["sit-wait"].frames.S.length;
  const frames = [];
  for (let i = 0; i < n; i++) {
    const cells = await Promise.all(views.map((v) => cell(after, "sit-wait", v, i)));
    frames.push(await sharp({ create: { width: views.length * w, height: h + 28, channels: 4, background: PAPER } })
      .composite([...views.map((v, k) => ({ input: label(`sit-wait ${v}`, w), left: k * w, top: 0 })), ...cells.map((input, k) => ({ input, left: k * w, top: 28 }))]).png().toBuffer());
  }
  const delay = Math.round(1000 / after.json.clips["sit-wait"].fps);
  await sharp(frames, { join: { animated: true } }).gif({ delay: frames.map(() => delay), loop: 0 }).toFile(join(outDir, "clip-sit-wait.gif"));
  console.log("clip-sit-wait.gif", n, `${delay} ms`);
}

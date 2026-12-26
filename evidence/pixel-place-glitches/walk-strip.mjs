// Scratch: frames of a walk into and out of a seat that faces the viewer, drawn with the committed sprites and the
// scene's own depth order. Top row of each case: the walker as a plain point (the old order). Bottom row: as the scene
// now draws it.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const ROOT = process.argv[2];
const OUT = process.argv[3];
const { loadScene, CELL } = await import(join(ROOT, 'scripts/iso-assets/places-sheet.mjs'));
const { default: sharp } = await import(join(ROOT, 'node_modules/sharp/lib/index.js'));
const scene = await loadScene(ROOT);
const sprites = JSON.parse(readFileSync(join(ROOT, 'public/iso/props/sprites.json'), 'utf8'));
const sheet = JSON.parse(readFileSync(join(ROOT, 'public/iso/characters/characters.json'), 'utf8'));
const atlas = sharp(readFileSync(join(ROOT, 'public/iso/characters', sheet.image)));
const layout = scene.layout.buildLayout(20);
const nav = scene.layout.navGridFromLayout(layout);
const statics = scene.scene.buildStatics(layout);
const props = new Map(layout.props.map((p) => [p.id, p]));
const REACH = 1.6;
const near = (item, focus) => Math.abs(item.gx - focus.gx) <= REACH + (item.w ?? 0) / 2 && Math.abs(item.gy - focus.gy) <= REACH + (item.d ?? 0) / 2;
const target = (zone, home, waiting = false) => {
  const slot = layout.zones[zone].slots[home];
  return scene.targets.seatTarget('a', slot, props.get(slot.prop), waiting);
};
const spot = (tx, ty) => ({ key: 'a', tx, ty, facing: 's' });
// [label, seat target, where it comes from, seat prop id]
const lib5 = layout.zones.library.slots[5];
const desk0 = layout.zones.workstation.slots[0];
const stool0 = layout.zones.waiting.slots[0];
const cases = [
  ['beanbag facing the viewer (library 5), walked into from the front', target('library', 5), spot(lib5.tx, lib5.ty + 2), lib5.prop],
  ['desk chair facing the viewer (desk 0), walked into from behind', target('workstation', 0), spot(desk0.tx + 2, desk0.ty - 1), desk0.prop],
  ['stool facing the viewer (waiting 0), walked into from the side', target('waiting', 0, true), spot(stool0.tx - 1, stool0.ty), stool0.prop],
];
const BACK = [10, 7, 4, 1, 0];
const COLS = BACK.length;
const width = COLS * CELL.w;
const rowsPerCase = 2;
const height = cases.length * rowsPerCase * CELL.h;
const overlays = [];
const text = [];
async function place(image, size, left, top, cell) {
  const x0 = Math.max(left, 0), y0 = Math.max(top, CELL.label), x1 = Math.min(left + size.w, CELL.w), y1 = Math.min(top + size.h, CELL.h);
  if (x1 <= x0 || y1 <= y0) return;
  const input = await image.clone().extract({ left: x0 - left, top: y0 - top, width: x1 - x0, height: y1 - y0 }).png().toBuffer();
  overlays.push({ input, left: cell.x + x0, top: cell.y + y0 });
}
for (const [ci, [name, seat, from, seatId]] of cases.entries()) {
  const m = new scene.motion.IsoMotion();
  m.update([from], nav, 0, false);
  m.update([seat], nav, 0, false);
  let end = 0;
  while (m.poses(end)[0].walking) end += 16;
  const focus = scene.layout.propDrawable(props.get(seatId));
  const origin = scene.projection.gridToScreen(focus.gx, focus.gy);
  const at = (gx, gy, gz = 0) => {
    const p = scene.projection.gridToScreen(gx, gy, gz);
    return { x: Math.round(CELL.w / 2 + p.sx - origin.sx), y: Math.round(CELL.focusY + p.sy - origin.sy) };
  };
  for (const [ri, rule] of ['before', 'after'].entries()) {
    for (const [fi, back] of BACK.entries()) {
      const again = new scene.motion.IsoMotion();
      again.update([from], nav, 0, false);
      again.update([seat], nav, 0, false);
      let pose;
      for (let t = 0; t <= end - back * 16; t += 16) pose = again.poses(t)[0];
      const drawn = rule === 'before' ? { ...pose, over: undefined } : pose;
      const item = scene.scene.agentItem(drawn, 'a', 1, 'working', true);
      const cell = { x: fi * CELL.w, y: (ci * rowsPerCase + ri) * CELL.h };
      const furniture = statics.filter((s) => s.kind === 'prop' && near(s, focus));
      const order = scene.depth.mergeDrawables(furniture, [item]);
      const seatOver = order.findIndex((o) => o.id === seatId) > order.findIndex((o) => o.id === 'a');
      text.push(`<rect x="${cell.x + 0.5}" y="${cell.y + 0.5}" width="${CELL.w - 1}" height="${CELL.h - 1}" fill="none" stroke="#d9d4c9"/>`);
      const when = back === 0 ? 'settled' : `${back} frame${back > 1 ? 's' : ''} before it settles`;
      text.push(`<text x="${cell.x + 14}" y="${cell.y + 23}" font-family="sans-serif" font-size="15" fill="#2c2c2c">${rule}: ${when}${seatOver ? ' — SEAT OVER AGENT' : ''}</text>`);
      if (fi === 0 && ri === 0) text.push(`<text x="${cell.x + 14}" y="${cell.y + 46}" font-family="sans-serif" font-size="15" font-weight="bold" fill="#2c2c2c">${name}</text>`);
      for (const rug of layout.props.filter((p) => scene.layout.FLAT_KINDS.has(p.kind))) {
        const d = scene.layout.propDrawable(rug);
        if (!near(d, focus)) continue;
        const frame = sprites.props[scene.assets.propArtId(rug)]?.frames[`${rug.facing ?? 0}@1`];
        const p = at(d.gx, d.gy);
        if (frame) await place(sharp(readFileSync(join(ROOT, 'public/iso/props', frame.src))), frame, p.x - frame.anchor.x, p.y - frame.anchor.y, cell);
      }
      for (const o of order) {
        if (o.kind === 'prop') {
          const frame = sprites.props[o.assetId]?.frames[`${o.facing}@1`];
          const p = at(o.gx, o.gy);
          await place(sharp(readFileSync(join(ROOT, 'public/iso/props', frame.src))), frame, p.x - frame.anchor.x, p.y - frame.anchor.y, cell);
          continue;
        }
        const { view, flip } = scene.characters.facingView(o.pose.facing);
        const clip = o.pose.clip ?? scene.characters.clipFor(o.activity, o.pose.walking);
        const frames = sheet.clips[clip].frames[view];
        const [x, y] = frames[o.pose.walking ? (fi * 2) % frames.length : 0];
        const { data, info } = await atlas.clone().extract({ left: x, top: y, width: sheet.frameSize.w, height: sheet.frameSize.h }).png().toBuffer({ resolveWithObject: true });
        const img = flip ? sharp(data).flop() : sharp(data);
        const anchorX = flip ? info.width - sheet.anchor.x : sheet.anchor.x;
        const p = at(o.pose.gx, o.pose.gy, o.pose.gz);
        await place(sharp(await img.png().toBuffer()), sheet.frameSize, p.x - anchorX, p.y - sheet.anchor.y, cell);
      }
    }
  }
}
const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${text.join('')}</svg>`);
const png = await sharp({ create: { width, height, channels: 4, background: '#f4f1ea' } }).composite([...overlays, { input: svg, left: 0, top: 0 }]).png().toBuffer();
writeFileSync(OUT, png);
console.log(`${width}x${height} -> ${OUT}`);
process.exit(0);

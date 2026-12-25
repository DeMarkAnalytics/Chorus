// pnpm iso:places [--out <png>] [--agents <n>]
// Contact sheet of the places agents settle in: every seat design in every direction the layout turns it (the library
// seats twice, with a reader and with a waiting agent), a bank of arcade cabinets and a whiteboard, each with its agents. Drawn from the committed sprites with the scene's own layout,
// place table, depth order and projection (src/lib/iso), so it shows what the Pixel View draws. No floor, walls or
// shadows: only furniture and bodies, at the art's native scale.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const MODULES = { layout: 'layout', targets: 'targets', motion: 'motion', depth: 'depth', scene: 'scene', projection: 'projection', assets: 'assets/index', characters: 'characters' };

// One cell of the sheet, in px at DPR 1; a case that spans two columns gets two. The focus (the tile the agent belongs
// on) sits `focusY` px down the cell, across its middle: room above it for a standing agent on the tile behind.
export const CELL = { w: 460, h: 540, label: 34, focusY: 424 };
const COLUMNS = 4;
const PAPER = '#f4f1ea';
const INK = '#2c2c2c';
// Furniture is drawn when its footprint comes within this many metres of the focus, so the desk and the neighbouring
// seats are in the picture.
const REACH = 1.6;

const ZONE_ACTIVITY = { workstation: 'working', library: 'researching', waiting: 'waiting', arcade: 'idle', whiteboard: 'planning' };

/** Load the scene's modules from src/lib/iso, through Vite for TypeScript and the `@/` alias. */
export async function loadScene(root = ROOT) {
  const { createServer } = await import('vite');
  const server = await createServer({
    root,
    configFile: false,
    appType: 'custom',
    logLevel: 'error',
    server: { middlewareMode: true, hmr: false, ws: false },
    resolve: { alias: { '@': join(root, 'src') } },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const scene = {};
    for (const [name, file] of Object.entries(MODULES)) scene[name] = await server.ssrLoadModule(`/src/lib/iso/${file}.ts`);
    return scene;
  } finally {
    await server.close();
  }
}

const agent = (zone, home, key = `${zone}:${home}`) => ({ key, name: key, activity: ZONE_ACTIVITY[zone], zone, home });

/**
 * The cells of the sheet for `layout`: one per seat design and direction among the desk, library and waiting slots
 * (the first slot of each), the library ones again with a waiting agent in the seat, then the first bank of cabinets
 * with its three players and the first whiteboard with two writers and a watcher.
 */
export function sheetCases(scene, layout) {
  const props = new Map(layout.props.map((p) => [p.id, p]));
  const cases = [];
  for (const zone of ['workstation', 'library', 'waiting']) {
    const seen = new Set();
    for (const slot of layout.zones[zone].slots) {
      const art = scene.assets.propArtId(props.get(slot.prop));
      if (seen.has(`${art} ${slot.facing}`)) continue;
      seen.add(`${art} ${slot.facing}`);
      // Centred on the seat as it is drawn: a desk chair is not in the middle of its tile.
      const seat = scene.layout.propDrawable(props.get(slot.prop));
      cases.push({ id: `${art}-${slot.facing}`, art, facing: slot.facing, focus: { gx: seat.gx, gy: seat.gy }, agents: [agent(zone, slot.index)] });
    }
  }
  // A waiting agent may sit in any library seat no researcher has. It is a waiting agent with a stool of its own
  // (`home`), sitting in `seat`.
  for (const reading of cases.filter((c) => c.agents[0].zone === 'library')) {
    const seat = layout.zones.library.slots[reading.agents[0].home];
    cases.push({ ...reading, id: `${reading.id}-waiting`, waiting: true, agents: [{ ...agent('waiting', 0, `waiting-in:${seat.key}`), seat }] });
  }
  const players = layout.zones.arcade.slots.slice(0, 3);
  if (players.length === 3) {
    cases.push({ id: 'arcade-bank', art: 'arcade', span: 2, facing: players[1].facing, focus: scene.layout.tileCentre(players[1].tx, players[1].ty), agents: players.map((s) => agent('arcade', s.index)) });
  }
  const board = layout.boards[0];
  if (board) {
    const prop = props.get(board.prop);
    // The first three of the board's places that are not against it: two of them step up to write, the third watches.
    const back = scene.targets.watchSlots(board, layout.zones.whiteboard.slots).slice(0, 3);
    cases.push({
      id: 'whiteboard',
      art: scene.assets.propArtId(prop),
      span: 2,
      facing: board.write[0].facing,
      focus: { gx: prop.tx + 1.6, gy: prop.ty + prop.d / 2 },
      agents: back.map((s) => agent('whiteboard', s.index)),
    });
  }
  return cases;
}

const near = (item, focus) => Math.abs(item.gx - focus.gx) <= REACH + (item.w ?? 0) / 2 && Math.abs(item.gy - focus.gy) <= REACH + (item.d ?? 0) / 2;

/** Where each case goes on the sheet: left to right, wrapping when a case does not fit the rest of its row. */
export function sheetCells(cases) {
  const cells = [];
  let column = 0;
  let row = 0;
  for (const c of cases) {
    const span = c.span ?? 1;
    if (column + span > COLUMNS) {
      column = 0;
      row++;
    }
    cells.push({ x: column * CELL.w, y: row * CELL.h, w: span * CELL.w });
    column += span;
  }
  return { cells, width: COLUMNS * CELL.w, height: (row + (cases.length > 0 ? 1 : 0)) * CELL.h };
}

/**
 * What one cell draws, back to front: rugs, then furniture and agents in the scene's depth order. Each layer names its
 * sprite and the px of the cell its anchor lands on; an agent's `hidden` says its own seat is drawn over it, and its
 * `sit` how many metres it is lowered onto the seat with its feet kept on the floor.
 */
export function composeCase(scene, layout, statics, sheetCase) {
  const origin = scene.projection.gridToScreen(sheetCase.focus.gx, sheetCase.focus.gy);
  const focusX = ((sheetCase.span ?? 1) * CELL.w) / 2;
  const at = (gx, gy, gz = 0) => {
    const p = scene.projection.gridToScreen(gx, gy, gz);
    return { x: Math.round(focusX + p.sx - origin.sx), y: Math.round(CELL.focusY + p.sy - origin.sy) };
  };
  const layers = [];
  for (const rug of layout.props.filter((p) => scene.layout.FLAT_KINDS.has(p.kind))) {
    const d = scene.layout.propDrawable(rug);
    if (near(d, sheetCase.focus)) layers.push({ kind: 'prop', id: rug.id, asset: scene.assets.propArtId(rug), facing: rug.facing ?? 0, ...at(d.gx, d.gy) });
  }
  const props = new Map(layout.props.map((p) => [p.id, p]));
  const elsewhere = new Map(sheetCase.agents.filter((a) => a.seat).map((a) => [a.key, scene.targets.seatTarget(a.key, a.seat, props.get(a.seat.prop), true)]));
  const targets = scene.targets.sceneTargets(sheetCase.agents, layout, undefined, elsewhere).targets;
  const activity = new Map(sheetCase.agents.map((a) => [a.key, a.activity]));
  const seats = new Map(sheetCase.agents.map((a) => [a.key, (a.seat ?? layout.zones[a.zone].slots[a.home]).prop]));
  const agents = targets.map((t) => scene.scene.agentItem(scene.motion.settledPose(t), t.key, 1, activity.get(t.key), true));
  const furniture = statics.filter((s) => s.kind === 'prop' && near(s, sheetCase.focus));
  for (const item of scene.depth.mergeDrawables(furniture, agents)) {
    if (item.kind === 'prop') {
      layers.push({ kind: 'prop', id: item.id, asset: item.assetId, facing: item.facing, ...at(item.gx, item.gy) });
      continue;
    }
    const { pose } = item;
    const { view, flip } = scene.characters.facingView(pose.facing);
    const clip = pose.clip ?? scene.characters.clipFor(item.activity, false);
    layers.push({ kind: 'agent', id: item.id, clip, view, flip, hidden: pose.under !== undefined && pose.under === seats.get(item.id), sit: pose.sit ?? 0, ...at(pose.gx, pose.gy, pose.gz) });
  }
  return layers;
}

/** The rows of a character frame that a body lowered `sit` metres onto its seat is cut at: hip line and drop, in px. */
export function seatedRows(scene, sheet, sit) {
  const perM = scene.scene.PX_PER_M_HEIGHT;
  return { hip: scene.characters.seatedHipRow(sheet.anchor.y, perM), drop: Math.round(sit * perM) };
}

// A frame redrawn as the scene draws a seated body: everything above the hip line moved down by `drop`, the legs
// between the hip line and the anchor squeezed into what is left, and the rows below the anchor as they are.
async function seated(sharp, frame, sheet, { hip, drop }) {
  const { w, h } = sheet.frameSize;
  const ay = sheet.anchor.y;
  const cut = (top, height) => sharp(frame).extract({ left: 0, top, width: w, height });
  const parts = [
    { input: await cut(0, hip).png().toBuffer(), left: 0, top: drop },
    { input: await cut(hip, ay - hip).resize(w, ay - hip - drop, { fit: 'fill' }).png().toBuffer(), left: 0, top: hip + drop },
    { input: await cut(ay, h - ay).png().toBuffer(), left: 0, top: ay },
  ];
  return sharp({ create: { width: w, height: h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite(parts).png().toBuffer();
}

const label = (c, layers) => {
  if (c.id === 'arcade-bank') return 'arcade: three players on the rugs';
  if (c.id === 'whiteboard') return 'whiteboard: two write, one watches';
  return `${c.art}, ${c.waiting ? 'waiting, ' : ''}facing ${c.facing}${layers.some((l) => l.hidden) ? ' (drawn over the agent)' : ''}`;
};

const escapeXml = (s) => s.replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch]);

/** Render the sheet for `agents` agents (the layout's headcount) and return it as a PNG buffer with its cases. */
export async function renderSheet(scene, { root = ROOT, agents = 20 } = {}) {
  const { default: sharp } = await import('sharp');
  const sprites = JSON.parse(readFileSync(join(root, 'public/iso/props/sprites.json'), 'utf8'));
  const sheet = JSON.parse(readFileSync(join(root, 'public/iso/characters/characters.json'), 'utf8'));
  const atlas = sharp(readFileSync(join(root, 'public/iso/characters', sheet.image)));
  const layout = scene.layout.buildLayout(agents);
  const statics = scene.scene.buildStatics(layout);
  // The two wide cases first, so the single ones fill whole rows after them.
  const cases = sheetCases(scene, layout).sort((a, b) => (b.span ?? 1) - (a.span ?? 1));
  const { cells, width, height } = sheetCells(cases);

  // A sprite cut to the part of it that lies inside its cell, placed on the sheet.
  const overlays = [];
  const place = async (image, size, left, top, cell) => {
    const x0 = Math.max(left, 0);
    const y0 = Math.max(top, CELL.label);
    const x1 = Math.min(left + size.w, cell.w);
    const y1 = Math.min(top + size.h, CELL.h);
    if (x1 <= x0 || y1 <= y0) return;
    const input = await image.clone().extract({ left: x0 - left, top: y0 - top, width: x1 - x0, height: y1 - y0 }).png().toBuffer();
    overlays.push({ input, left: cell.x + x0, top: cell.y + y0 });
  };

  const text = [];
  for (const [i, sheetCase] of cases.entries()) {
    const cell = cells[i];
    const layers = composeCase(scene, layout, statics, sheetCase);
    text.push(`<rect x="${cell.x + 0.5}" y="${cell.y + 0.5}" width="${cell.w - 1}" height="${CELL.h - 1}" fill="none" stroke="#d9d4c9"/>`);
    text.push(`<text x="${cell.x + 14}" y="${cell.y + 23}" font-family="sans-serif" font-size="16" fill="${INK}">${escapeXml(label(sheetCase, layers))}</text>`);
    for (const layer of layers) {
      if (layer.kind === 'prop') {
        const frame = sprites.props[layer.asset]?.frames[`${layer.facing}@1`];
        if (!frame) throw new Error(`no committed sprite for ${layer.asset} facing ${layer.facing}`);
        await place(sharp(readFileSync(join(root, 'public/iso/props', frame.src))), frame, layer.x - frame.anchor.x, layer.y - frame.anchor.y, cell);
        continue;
      }
      const [x, y] = sheet.clips[layer.clip].frames[layer.view][0];
      const { data, info } = await atlas.clone().extract({ left: x, top: y, width: sheet.frameSize.w, height: sheet.frameSize.h }).png().toBuffer({ resolveWithObject: true });
      const frame = layer.flip ? sharp(data).flop() : sharp(data);
      // A mirrored frame turns about the anchor's column.
      const anchorX = layer.flip ? info.width - sheet.anchor.x : sheet.anchor.x;
      const drawn = layer.sit ? await seated(sharp, await frame.png().toBuffer(), sheet, seatedRows(scene, sheet, layer.sit)) : await frame.png().toBuffer();
      await place(sharp(drawn), sheet.frameSize, layer.x - anchorX, layer.y - sheet.anchor.y, cell);
    }
  }
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${text.join('')}</svg>`);
  const png = await sharp({ create: { width, height, channels: 4, background: PAPER } }).composite([...overlays, { input: svg, left: 0, top: 0 }]).png().toBuffer();
  return { png, cases, width, height };
}

async function main(argv) {
  const arg = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const out = resolve(arg('--out') ?? join(tmpdir(), 'pixel-view-places.png'));
  const agents = Number(arg('--agents') ?? 20);
  if (!Number.isInteger(agents) || agents < 1) throw new Error('--agents takes a whole number of 1 or more');
  const { png, cases, width, height } = await renderSheet(await loadScene(), { agents });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, png);
  console.log(`${cases.length} places, ${width}x${height} px -> ${out}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}

import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import * as assets from '@/lib/iso/assets';
import * as characters from '@/lib/iso/characters';
import * as depth from '@/lib/iso/depth';
import * as layoutModule from '@/lib/iso/layout';
import * as motion from '@/lib/iso/motion';
import * as projection from '@/lib/iso/projection';
import * as sceneModule from '@/lib/iso/scene';
import * as targets from '@/lib/iso/targets';
import { CELL, composeCase, renderSheet, seatedRows, sheetCases, sheetCells } from '../places-sheet.mjs';

// The modules the script loads through Vite, here from the test runner.
const scene = { layout: layoutModule, targets, motion, depth, scene: sceneModule, projection, assets, characters };
const layout = layoutModule.buildLayout(20);
const statics = sceneModule.buildStatics(layout);
const cases = sheetCases(scene, layout);
const byId = (id) => cases.find((c) => c.id === id);
const compose = (id) => composeCase(scene, layout, statics, byId(id));

describe('places sheet cases', () => {
  it('has one case for every seat design in every direction the layout turns it, a bank of cabinets and a whiteboard', () => {
    // Worked out here from the slots, not from the script's own walk.
    const props = new Map(layout.props.map((p) => [p.id, p]));
    const want = new Set(['arcade-bank', 'whiteboard']);
    for (const zone of ['workstation', 'library', 'waiting']) {
      for (const slot of layout.zones[zone].slots) want.add(`${assets.propArtId(props.get(slot.prop))}-${slot.facing}`);
    }
    // Each library seat a second time, with a waiting agent in it.
    for (const slot of layout.zones.library.slots) want.add(`${assets.propArtId(props.get(slot.prop))}-${slot.facing}-waiting`);
    expect(new Set(cases.map((c) => c.id))).toEqual(want);
    expect(cases).toHaveLength(want.size);
    expect([...want].sort()).toEqual([
      'arcade-bank', 'chair-a-ne', 'chair-a-sw', 'chair-b-ne', 'chair-b-sw',
      'libseat-a-ne', 'libseat-a-ne-waiting', 'libseat-a-se', 'libseat-a-se-waiting', 'libseat-a-sw', 'libseat-a-sw-waiting',
      'libseat-b-ne', 'libseat-b-ne-waiting', 'libseat-b-nw', 'libseat-b-nw-waiting', 'libseat-b-sw', 'libseat-b-sw-waiting',
      'wait-a-ne', 'wait-a-sw', 'wait-b-ne', 'wait-b-sw', 'whiteboard',
    ]);
    // A larger room turns its seats no other way.
    const big = layoutModule.buildLayout(60);
    expect(new Set(sheetCases(scene, big).map((c) => c.id))).toEqual(want);
  });

  it('leaves out the cabinets and the whiteboard when the layout has neither', () => {
    const bare = { ...layout, boards: [], zones: { ...layout.zones, arcade: { ...layout.zones.arcade, slots: [] } } };
    expect(sheetCases(scene, bare).map((c) => c.id)).not.toContain('arcade-bank');
    expect(sheetCases(scene, bare).map((c) => c.id)).not.toContain('whiteboard');
  });
});

describe('places sheet layers', () => {
  const order = (layers, id) => layers.findIndex((l) => l.id === id);

  it('draws a seat with its back to the viewer over its agent, and any other seat under it', () => {
    for (const c of cases.filter((x) => x.agents.length === 1)) {
      const layers = composeCase(scene, layout, statics, c);
      const agent = layers.find((l) => l.kind === 'agent');
      // The seat the agent is in: its own, or for a waiting agent in the library the one it was given.
      const slot = c.agents[0].seat ?? layout.zones[c.agents[0].zone].slots[c.agents[0].home];
      // A stool has no back, so it never hides its agent.
      expect(agent.hidden, c.id).toBe(!c.art.startsWith('wait-') && (c.facing === 'ne' || c.facing === 'nw'));
      expect(order(layers, agent.id) < order(layers, slot.prop), c.id).toBe(agent.hidden);
      expect(layers.find((l) => l.id === slot.prop).asset).toBe(c.art);
    }
  });

  it('puts the agent where the scene settles it: off the tile centre, lowered into a seat', () => {
    const centre = { x: CELL.w / 2, y: CELL.focusY };
    const seat = compose('libseat-b-sw').find((l) => l.kind === 'agent');
    // Back into the beanbag (away from the viewer: up the screen and to the right) and down into it; the drop outweighs the rise.
    expect(seat.x).toBe(centre.x + 23);
    expect(seat.y).toBeGreaterThan(centre.y);
    // On the stool, lowered a little onto it, and drawn after it.
    const stool = compose('wait-a-sw');
    const sitter = stool.find((l) => l.kind === 'agent');
    const seatOf = stool.find((l) => l.asset === 'wait-a' && l.x === centre.x);
    expect(Math.abs(sitter.y - seatOf.y)).toBeLessThanOrEqual(4);
    expect(sitter).toMatchObject({ clip: 'sit-wait', view: 'SE', flip: true, sit: 0.07, hidden: false });
    expect(stool.indexOf(sitter)).toBeGreaterThan(stool.indexOf(seatOf));
    expect(compose('chair-a-sw').find((l) => l.kind === 'agent')).toMatchObject({ clip: 'type', view: 'SE', flip: true, sit: 0.28 });
    // Lowered onto the chair as the scene draws it: the frame is cut at the hip line and the body moved down.
    expect(seatedRows(scene, { anchor: { x: 112, y: 310 } }, 0.28)).toEqual({ hip: 213, drop: 44 });
    expect(seat.sit).toBe(0);
    expect(compose('libseat-a-se').find((l) => l.kind === 'agent')).toMatchObject({ clip: 'read', view: 'SE', flip: false });
    expect(compose('wait-b-ne').find((l) => l.kind === 'agent')).toMatchObject({ clip: 'sit-wait', view: 'NE', flip: false });
    // A waiting agent in a library seat: the seated waiting clip in the seat a reader would have, hidden as a reader is.
    expect(compose('libseat-a-se-waiting').find((l) => l.kind === 'agent')).toMatchObject({ clip: 'sit-wait', view: 'SE', flip: false, hidden: false });
    expect(compose('libseat-b-nw-waiting').find((l) => l.kind === 'agent')).toMatchObject({ clip: 'sit-wait', view: 'NE', flip: true, hidden: true });
    expect(compose('libseat-b-nw-waiting').some((l) => l.asset === 'libseat-b')).toBe(true);
  });

  it('shows the desk and the neighbouring seats around a desk chair, each from its committed sprite', () => {
    const layers = compose('chair-a-ne');
    const kinds = layers.filter((l) => l.kind === 'prop').map((l) => l.asset.replace(/-[a-c]$/, ''));
    expect(kinds.filter((k) => k === 'desk').length).toBeGreaterThanOrEqual(1);
    expect(kinds.filter((k) => k === 'chair').length).toBeGreaterThanOrEqual(2);
    for (const l of layers.filter((x) => x.kind === 'prop')) expect([0, 90, 180, 270]).toContain(l.facing);
  });

  it('lays the rugs first, then three players each in front of a cabinet', () => {
    const layers = compose('arcade-bank');
    expect(layers.slice(0, 2).map((l) => l.asset)).toEqual(['rug', 'rug']);
    const players = layers.filter((l) => l.kind === 'agent');
    expect(players.map((p) => p.clip)).toEqual(['play', 'play', 'play']);
    for (const p of players) expect(order(layers, p.id)).toBeGreaterThan(order(layers, `arcade:${p.id.split(':')[1]}:arcade`));
    expect(byId('arcade-bank').span).toBe(2);
  });

  it('has two agents writing at the board and a third standing to watch', () => {
    const layers = compose('whiteboard');
    expect(layers.filter((l) => l.kind === 'agent').map((l) => l.clip).sort()).toEqual(['idle-wait', 'write', 'write']);
    expect(layers.some((l) => l.asset?.startsWith('board-'))).toBe(true);
  });
});

describe('places sheet layout', () => {
  it('fills rows left to right and wraps a case that does not fit the rest of its row', () => {
    const one = {};
    const two = { span: 2 };
    expect(sheetCells([])).toEqual({ cells: [], width: 4 * CELL.w, height: 0 });
    const { cells, height } = sheetCells([one, one, one, two, two, one, one, one]);
    expect(cells.map((c) => [c.x / CELL.w, c.y / CELL.h, c.w / CELL.w])).toEqual([[0, 0, 1], [1, 0, 1], [2, 0, 1], [0, 1, 2], [2, 1, 2], [0, 2, 1], [1, 2, 1], [2, 2, 1]]);
    expect(height).toBe(3 * CELL.h);
  });

  it('renders every case into its cell from the committed sprites', async () => {
    const { png, cases: drawn, width, height } = await renderSheet(scene);
    expect(drawn).toHaveLength(cases.length);
    // The two wide cases share the first row; the twenty others fill five more.
    expect([width, height]).toEqual([4 * CELL.w, 6 * CELL.h]);
    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([width, height]);
    // The paper, from inside the first cell's label strip, clear of the cell's outline and its text.
    const corner = (2 * width + 2) * info.channels;
    const paper = [...data.subarray(corner, corner + 3)];
    expect(paper).toEqual([0xf4, 0xf1, 0xea]);
    // Furniture and bodies cover a good part of every cell; the label strip aside, nothing else is drawn in one.
    const { cells } = sheetCells(drawn);
    for (const cell of cells) {
      let drawnPx = 0;
      for (let y = cell.y + CELL.label; y < cell.y + CELL.h; y += 4) {
        for (let x = cell.x + 4; x < cell.x + cell.w - 4; x += 4) {
          const i = (y * width + x) * info.channels;
          if (data[i] !== paper[0] || data[i + 1] !== paper[1] || data[i + 2] !== paper[2]) drawnPx++;
        }
      }
      expect(drawnPx / (((CELL.h - CELL.label) * cell.w) / 16), `${cell.x},${cell.y}`).toBeGreaterThan(0.08);
    }
  }, 60_000);
});

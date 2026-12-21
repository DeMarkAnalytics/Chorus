import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { AO, CAMERA, LIGHTS, makeCamera } from '../camera.mjs';
import { FACINGS } from '../lib.mjs';

// Schema and consistency checks for the approved art-direction list (PRD b7c76bd0 plus the style-mock corrections).
const FILE = fileURLToPath(new URL('../../../assets/iso/props/art-direction.json', import.meta.url));
const doc = JSON.parse(readFileSync(FILE, 'utf8'));
const { style, assets } = doc;

const HEX = /^#[0-9A-F]{6}$/;
const ID = /^[a-z][a-z0-9-]*$/;
const SOURCES = ['meshy', 'drawn'];
const ZONES = ['workstation', 'waiting', 'library', 'whiteboard', 'arcade', 'decor', 'architecture'];
const ASSET_KEYS = new Set(['id', 'variantOf', 'zone', 'source', 'footprintM', 'footprintTiles', 'frame', 'prompt', 'drawn', 'boundsHeightM', 'mountHeightM', 'zones', 'edges', 'notes']);
const paletteHex = new Set(style.palette.map((p) => p.hex));
const paletteIds = new Set(style.palette.map((p) => p.id));
const hexOf = (n) => `#${n.toString(16).toUpperCase().padStart(6, '0')}`;
const isPos = (n) => typeof n === 'number' && Number.isFinite(n) && n > 0;

// Projects the asset's bounding box through the bake camera at every facing and returns the DPR-1 pixel extents.
function projectedBounds(asset) {
  const f = style.frames[asset.frame];
  const cam = makeCamera({ frameW: f.w, frameH: f.h, anchorY: f.anchorY });
  cam.updateMatrixWorld();
  const [w, d, h] = asset.footprintM;
  const height = asset.boundsHeightM ?? h;
  const y0 = asset.mountHeightM !== undefined ? asset.mountHeightM - height / 2 : 0;
  const b = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (const deg of FACINGS) {
    const r = (deg * Math.PI) / 180;
    for (const x of [-w / 2, w / 2]) for (const z of [-d / 2, d / 2]) for (const y of [y0, y0 + height]) {
      const p = new Vector3(x * Math.cos(r) + z * Math.sin(r), y, -x * Math.sin(r) + z * Math.cos(r)).project(cam);
      const px = ((p.x + 1) / 2) * f.w;
      const py = ((1 - p.y) / 2) * f.h;
      b.minX = Math.min(b.minX, px); b.maxX = Math.max(b.maxX, px);
      b.minY = Math.min(b.minY, py); b.maxY = Math.max(b.maxY, py);
    }
  }
  return { frame: f, ...b };
}

describe('art-direction.json schema', () => {
  it('has a versioned style block that matches the bake camera and light rig', () => {
    expect(doc.version).toBe(1);
    expect(style.pxPerMetre).toBe(CAMERA.pxPerMetre);
    expect(style.camera.elevationDeg).toBe(CAMERA.elevationDeg);
    expect(style.camera.yawDeg).toBe(CAMERA.yawDeg);
    expect(style.camera.facings).toEqual(FACINGS);
    expect(style.bakeDpr).toBe(2);
    expect(style.light.key).toMatchObject({ colour: hexOf(LIGHTS.key.color), intensity: LIGHTS.key.intensity, position: LIGHTS.key.position });
    expect(style.light.fill).toMatchObject({ sky: hexOf(LIGHTS.fill.sky), ground: hexOf(LIGHTS.fill.ground), intensity: LIGHTS.fill.intensity });
    expect(style.light.ao).toMatchObject({ radiusM: AO.radius, blendIntensity: AO.blendIntensity });
    expect(style.light.castShadows).toBe(false);
  });

  it('has the 11-colour PRD palette with unique ids and upper-case hex', () => {
    expect(style.palette).toHaveLength(11);
    expect(paletteIds.size).toBe(11);
    for (const p of style.palette) {
      expect(p.id).toMatch(ID);
      expect(p.hex, p.id).toMatch(HEX);
      expect(p.name && p.role, p.id).toBeTruthy();
    }
    expect(paletteHex.size).toBe(11);
    for (const a of style.accents) expect(paletteIds.has(a), a).toBe(true);
    expect(paletteIds.has(style.contactShadow.colour)).toBe(true);
  });

  it('defines frame classes with integer sizes and anchors inside the frame', () => {
    expect(style.frames.S).toEqual({ w: 256, h: 256, anchorY: 190 });
    for (const [k, f] of Object.entries(style.frames)) {
      expect(Number.isInteger(f.w) && Number.isInteger(f.h) && Number.isInteger(f.anchorY), k).toBe(true);
      expect(f.anchorY > 0 && f.anchorY < f.h && f.w <= 1024 && f.h <= 1024, k).toBe(true);
    }
    const s = style.drawnFaceShading;
    expect(s.top >= s.left && s.left >= s.right && s.right > 0 && s.top <= 1).toBe(true);
  });

  it('lists 27 assets with unique ids: 17 furniture, 6 decor, 4 drawn architecture', () => {
    const ids = assets.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(assets).toHaveLength(27);
    const furniture = assets.filter((a) => !['decor', 'architecture'].includes(a.zone));
    expect(furniture).toHaveLength(17);
    expect(assets.filter((a) => a.zone === 'decor')).toHaveLength(6);
    const arch = assets.filter((a) => a.zone === 'architecture');
    expect(arch.map((a) => a.id).sort()).toEqual(['floor-carpet', 'floor-wood', 'wall-full', 'wall-half']);
    expect(arch.every((a) => a.source === 'drawn')).toBe(true);
    expect(assets.filter((a) => a.source === 'meshy')).toHaveLength(23);
  });

  it('gives every asset a valid shape', () => {
    for (const a of assets) {
      for (const k of Object.keys(a)) expect(ASSET_KEYS.has(k), `${a.id}.${k}`).toBe(true);
      expect(a.id).toMatch(ID);
      expect(a.variantOf, a.id).toMatch(ID);
      expect(a.id === a.variantOf || a.id.startsWith(`${a.variantOf}-`), a.id).toBe(true);
      expect(ZONES, a.id).toContain(a.zone);
      expect(SOURCES, a.id).toContain(a.source);
      expect(a.footprintM, a.id).toHaveLength(3);
      expect(a.footprintM.every(isPos), a.id).toBe(true);
      expect(a.footprintTiles, a.id).toEqual([Math.ceil(a.footprintM[0] - 1e-9), Math.ceil(a.footprintM[1] - 1e-9)].map((n) => Math.max(1, n)));
      expect(Object.keys(style.frames), a.id).toContain(a.frame);
      if (a.boundsHeightM !== undefined) expect(a.boundsHeightM >= a.footprintM[2], a.id).toBe(true);
      if (a.zones !== undefined) for (const z of a.zones) expect(ZONES, a.id).toContain(z);
    }
  });

  it('gives every meshy item a template prompt that uses only palette colours, and drawn items none', () => {
    for (const a of assets.filter((x) => x.source === 'meshy')) {
      const p = a.prompt;
      expect(typeof p === 'string' && p.length > 0, a.id).toBe(true);
      expect(p.startsWith('Stylized low-poly '), a.id).toBe(true);
      expect(p, a.id).toContain('. Simple bevelled shapes, soft matte materials, warm office palette: ');
      expect(p.endsWith('No text, no logos, no clutter, no baked shadows, no floor or background.'), a.id).toBe(true);
      const size = p.match(/Single object, centred, (upright|lying flat), real-world size about ([\d.]+) x ([\d.]+) x ([\d.]+) m\./);
      expect(size, a.id).not.toBeNull();
      expect(size.slice(2).map(Number), a.id).toEqual(a.footprintM);
      const hexes = p.match(/#[0-9A-Fa-f]{6}\b/g) ?? [];
      expect(hexes.length, a.id).toBeGreaterThan(0);
      for (const h of hexes) expect(paletteHex.has(h), `${a.id} uses ${h}`).toBe(true);
      expect(a.drawn, a.id).toBeUndefined();
    }
    for (const a of assets.filter((x) => x.source === 'drawn')) {
      expect(a.prompt, a.id).toBeUndefined();
      const colours = [a.drawn.base, a.drawn.skirting?.colour, a.drawn.cap?.colour].filter(Boolean);
      for (const c of colours) expect(paletteIds.has(c), `${a.id} uses ${c}`).toBe(true);
    }
  });

  it("fits each asset's projected footprint inside its frame class at every facing", () => {
    for (const a of assets) {
      const { frame, minX, maxX, minY, maxY } = projectedBounds(a);
      expect(minX >= 0 && maxX <= frame.w, `${a.id} x ${minX.toFixed(1)}..${maxX.toFixed(1)} in ${frame.w}`).toBe(true);
      expect(minY >= 0 && maxY <= frame.h, `${a.id} y ${minY.toFixed(1)}..${maxY.toFixed(1)} in ${frame.h}`).toBe(true);
    }
  });

  it('projects the world origin onto the frame anchor and a 1 m tile to the documented diamond', () => {
    const f = style.frames.S;
    const cam = makeCamera({ frameW: f.w, frameH: f.h, anchorY: f.anchorY });
    cam.updateMatrixWorld();
    const o = new Vector3(0, 0, 0).project(cam);
    expect(((o.x + 1) / 2) * f.w).toBeCloseTo(f.w / 2, 6);
    expect(((1 - o.y) / 2) * f.h).toBeCloseTo(f.anchorY, 6);
    const tile = projectedBounds({ footprintM: [1, 1, 1e-9], frame: 'S' });
    expect(Math.round(tile.maxX - tile.minX)).toBe(style.tile.diamondPx[0]);
    expect(Math.round(tile.maxY - tile.minY)).toBe(style.tile.diamondPx[1]);
  });
});

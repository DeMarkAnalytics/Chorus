import { join } from 'node:path';
import { Color, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { AO, CAMERA, LIGHTS, makeCamera } from '../camera.mjs';
import { CAPS, DEFAULT_ASSETS_DIR, DPRS, FACINGS, frameOf, ID_RE, readJson } from '../lib.mjs';

// Schema and consistency checks for the approved art-direction list (PRD b7c76bd0 plus the style-mock corrections).
const doc = readJson(join(DEFAULT_ASSETS_DIR, 'art-direction.json'));
const { style, assets } = doc;

const HEX = /^#[0-9A-F]{6}$/;
const SOURCES = ['meshy', 'drawn'];
const ZONES = ['workstation', 'waiting', 'library', 'whiteboard', 'arcade', 'decor', 'architecture'];
const ASSET_KEYS = new Set(['id', 'variantOf', 'zone', 'source', 'footprintM', 'footprintTiles', 'frame', 'prompt', 'drawn', 'boundsHeightM', 'mountHeightM', 'zones', 'notes']);
const paletteHex = new Set(style.palette.map((p) => p.hex));
const paletteIds = new Set(style.palette.map((p) => p.id));
const hexOf = (n) => `#${new Color(n).getHexString().toUpperCase()}`;
const isPosNum = (n) => typeof n === 'number' && Number.isFinite(n) && n > 0;
const Y_AXIS = new Vector3(0, 1, 0);
const MESHY_PROMPT_MAX = 600; // Meshy text-to-3D prompt limit (characters)
const MESHY_MARGIN_PX = 2;

const frameCamera = (f) => {
  const cam = makeCamera({ frameW: f.w, frameH: f.h, anchorY: f.anchorY });
  cam.updateMatrixWorld();
  return cam;
};
// World point to DPR-1 frame pixels (y down from the top edge).
const toPx = (v, cam, f) => {
  const p = v.clone().project(cam);
  return [((p.x + 1) / 2) * f.w, ((1 - p.y) / 2) * f.h];
};

// Projects the asset's bounding box through the bake camera at every facing and returns the DPR-1 pixel extents.
function projectedBounds(asset) {
  const f = style.frames[asset.frame];
  const cam = frameCamera(f);
  const [w, d, h] = asset.footprintM;
  const height = asset.boundsHeightM ?? h;
  const y0 = asset.mountHeightM !== undefined ? asset.mountHeightM - height / 2 : 0;
  const b = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (const deg of FACINGS) {
    const r = (deg * Math.PI) / 180;
    for (const x of [-w / 2, w / 2]) for (const z of [-d / 2, d / 2]) for (const y of [y0, y0 + height]) {
      const [px, py] = toPx(new Vector3(x, y, z).applyAxisAngle(Y_AXIS, r), cam, f);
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
    expect(style.dprs).toEqual(DPRS);
    expect(style.bakeDpr).toBe(Math.max(...DPRS));
    expect(style.limits).toEqual({ maxTris: CAPS.maxTris, maxGlbBytes: CAPS.maxBytes, maxTexturePx: CAPS.maxTexture });
    expect(style.meshy).toMatchObject({ targetPolycount: CAPS.maxTris, texturePx: CAPS.maxTexture });
    expect(style.light.key).toMatchObject({ colour: hexOf(LIGHTS.key.color), intensity: LIGHTS.key.intensity, position: LIGHTS.key.position });
    expect(style.light.fill).toMatchObject({ sky: hexOf(LIGHTS.fill.sky), ground: hexOf(LIGHTS.fill.ground), intensity: LIGHTS.fill.intensity });
    expect(style.light.ao).toMatchObject({ radiusM: AO.radius, blendIntensity: AO.blendIntensity });
    expect(style.light.castShadows).toBe(false);
  });

  it('has exactly the 11-colour PRD palette', () => {
    expect(Object.fromEntries(style.palette.map((p) => [p.id, p.hex]))).toEqual({
      oak: '#C99A66', walnut: '#8A5A3B', cream: '#EFE6D4', 'warm-grey': '#A39E93', charcoal: '#3A3A3C', teal: '#3F8F8A',
      coral: '#D0705A', mustard: '#D9A441', leaf: '#5F9A5A', 'screen-teal': '#22403E', 'pale-blue': '#A9CFE0',
    });
    expect(paletteIds.size).toBe(11);
    for (const p of style.palette) {
      expect(p.id).toMatch(ID_RE);
      expect(p.hex, p.id).toMatch(HEX);
      expect(p.name && p.role, p.id).toBeTruthy();
    }
    expect(paletteHex.size).toBe(11);
    for (const a of style.accents) expect(paletteIds.has(a), a).toBe(true);
    expect(paletteIds.has(style.contactShadow.colour)).toBe(true);
  });

  it('defines frame classes with integer sizes and anchors inside the frame', () => {
    expect(style.frames.S).toEqual(frameOf({}));
    // T and X are the PRD's classes; R is 512x256/128, not the PRD's 512x192/96, which cannot hold a 1.5 x 2.0 m rug.
    expect(style.frames).toEqual({
      S: frameOf({}),
      T: { w: 256, h: 448, anchorY: 384 },
      X: { w: 384, h: 512, anchorY: 416 },
      R: { w: 512, h: 256, anchorY: 128 },
    });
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
      expect(a.id).toMatch(ID_RE);
      expect(a.variantOf, a.id).toMatch(ID_RE);
      expect(a.id === a.variantOf || a.id.startsWith(`${a.variantOf}-`), a.id).toBe(true);
      expect(ZONES, a.id).toContain(a.zone);
      expect(SOURCES, a.id).toContain(a.source);
      expect(a.footprintM, a.id).toHaveLength(3);
      expect(a.footprintM.every(isPosNum), a.id).toBe(true);
      // Same { w, d } shape as the manifest's footprint; isPosNum guarantees each is at least 1.
      expect(a.footprintTiles, a.id).toEqual({ w: Math.ceil(a.footprintM[0] - 1e-9), d: Math.ceil(a.footprintM[1] - 1e-9) });
      expect(Object.keys(style.frames), a.id).toContain(a.frame);
      if (a.boundsHeightM !== undefined) expect(a.boundsHeightM >= a.footprintM[2], a.id).toBe(true);
      if (a.zones !== undefined) for (const z of a.zones) expect(ZONES, a.id).toContain(z);
    }
  });

  it('gives every meshy item a template prompt that uses only palette colours, and drawn items none', () => {
    for (const a of assets.filter((x) => x.source === 'meshy')) {
      const p = a.prompt;
      expect(p?.startsWith('Stylized low-poly '), a.id).toBe(true);
      expect(p, a.id).toContain('. Simple bevelled shapes, soft matte materials, warm office palette: ');
      expect(p.endsWith('No text, no logos, no clutter, no baked shadows, no floor or background.'), a.id).toBe(true);
      const size = p.match(/Single object, centred, (upright|lying flat), real-world size about ([\d.]+) x ([\d.]+) x ([\d.]+) m\./);
      expect(size, a.id).not.toBeNull();
      expect(size.slice(2).map(Number), a.id).toEqual(a.footprintM);
      expect(p.length, `${a.id} prompt length`).toBeLessThanOrEqual(MESHY_PROMPT_MAX);
      const hexes = p.match(/#[0-9A-Fa-f]{6}\b/g) ?? [];
      expect(hexes.length, a.id).toBeGreaterThan(0);
      for (const h of hexes) expect(paletteHex.has(h), `${a.id} uses ${h}`).toBe(true);
      // The palette clause names exactly the colours the variant details use.
      const [details, rest] = p.split('. Simple bevelled shapes, soft matte materials, warm office palette: ');
      const listed = new Set(rest.split('. Single object')[0].match(/#[0-9A-F]{6}/g));
      expect(listed, a.id).toEqual(new Set(details.match(/#[0-9A-F]{6}/g)));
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
      // Real meshes overhang their box a little, so Meshy items keep a margin; drawn pieces are exact polygons.
      const m = a.source === 'meshy' ? MESHY_MARGIN_PX : 0;
      expect(minX >= m && maxX <= frame.w - m, `${a.id} x ${minX.toFixed(1)}..${maxX.toFixed(1)} in ${frame.w}`).toBe(true);
      expect(minY >= m && maxY <= frame.h - m, `${a.id} y ${minY.toFixed(1)}..${maxY.toFixed(1)} in ${frame.h}`).toBe(true);
    }
  });

  it('projects the world origin onto the frame anchor and a 1 m tile to the documented diamond', () => {
    const f = style.frames.S;
    const [ox, oy] = toPx(new Vector3(0, 0, 0), frameCamera(f), f);
    expect(ox).toBeCloseTo(f.w / 2, 6);
    expect(oy).toBeCloseTo(f.anchorY, 6);
    const tile = projectedBounds({ footprintM: [1, 1, 1e-9], frame: 'S' });
    expect(Math.round(tile.maxX - tile.minX)).toBe(style.tile.diamondPx[0]);
    expect(Math.round(tile.maxY - tile.minY)).toBe(style.tile.diamondPx[1]);
  });
});

describe('manifest.json against the art-direction list', () => {
  it('carries every Meshy item with the footprint, frame and mount height the list gives it', () => {
    const { assets: baked } = readJson(join(DEFAULT_ASSETS_DIR, 'manifest.json'));
    const pick = ({ footprint, frame, mountHeightM }) => ({ footprint, frame, mountHeightM });
    const listed = assets.filter((a) => a.source === 'meshy').map((a) => [a.id, { footprint: a.footprintTiles, frame: style.frames[a.frame], mountHeightM: a.mountHeightM }]);
    expect(Object.fromEntries(Object.entries(baked).map(([id, e]) => [id, pick(e)]))).toEqual(Object.fromEntries(listed));
  });

  it('sizes every Meshy item to the size the list gives it', () => {
    const { assets: baked } = readJson(join(DEFAULT_ASSETS_DIR, 'manifest.json'));
    for (const { id, source, footprintM: [w, d, h], boundsHeightM } of assets) if (source === 'meshy') expect(baked[id].sizing?.targetM, id).toEqual([w, boundsHeightM ?? h, d]);
  });
});

// The scripted steps between a raw Meshy GLB and iso:optimize, driven only by an asset's manifest entry (iso:optimize --prepare):
//   sizing          rotate and scale the model to its art-direction size, standing on y = 0 and centred on x/z
//   localEdit.steps zero-credit repairs, in order: recolour, repaint (both optionally bounded by a UV rectangle), borrowTexel, alignNormals, dropComponent, addQuad
import { getBounds } from '@gltf-transform/core';
import { compactPrimitive, prune, transformMesh, unweld, weld } from '@gltf-transform/functions';
import sharp from 'sharp';

const hexRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const round3 = (v) => +v.toFixed(3);
const sizeOf = (doc) => { const b = getBounds(doc.getRoot().listScenes()[0]); return [0, 1, 2].map((i) => b.max[i] - b.min[i]); };

function rotation(axis, deg) {
  const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  return axis === 'x' ? [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1] : [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1];
}

const FITS = {
  'uniform fit inside [w, h, d]': (r) => [Math.min(...r), Math.min(...r)],
  'fit height': ([, y]) => [y, y],
  'uniform fit inside [w, h, d]; height set to spec': ([x, y, z]) => [Math.min(x, z), y], // flat items take the spec thickness
};

export function applySizing(doc, sizing) {
  const fit = FITS[sizing.method];
  if (!fit) throw new Error(`unknown sizing.method "${sizing.method}"`);
  const meshNodes = doc.getRoot().listNodes().filter((n) => n.getMesh());
  for (const n of meshNodes) if (n.getTranslation().some(Boolean) || n.getRotation()[3] !== 1 || n.getScale().some((v) => v !== 1)) throw new Error('a mesh node has its own transform; not handled');
  const apply = (m) => meshNodes.forEach((n) => transformMesh(n.getMesh(), m));
  if (sizing.rotateXDeg) apply(rotation('x', sizing.rotateXDeg));
  if (sizing.rotateYDeg) apply(rotation('y', sizing.rotateYDeg));
  const { min, max } = getBounds(doc.getRoot().listScenes()[0]);
  const [s, sy] = fit([0, 1, 2].map((i) => sizing.targetM[i] / (max[i] - min[i])));
  apply([s, 0, 0, 0, 0, sy, 0, 0, 0, 0, s, 0, (-(max[0] + min[0]) / 2) * s, -min[1] * sy, (-(max[2] + min[2]) / 2) * s, 1]);
  return s;
}

// Rewrites every base-colour texel that `edit(data, i)` returns true for; fails when none match, so a stale step cannot pass silently.
// With match.uv ({ min, max }, 0-1 from the image's top left, as glTF UVs run) only texels whose centre is inside that rectangle are offered.
async function editTexels(doc, op, { uv }, edit) {
  const textures = new Set(doc.getRoot().listMaterials().map((m) => m.getBaseColorTexture()).filter(Boolean));
  let n = 0;
  for (const t of textures) {
    const { data, info } = await sharp(t.getImage()).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const { width: w, height: h } = info;
    const inside = uv ? (x, y) => (x + 0.5) / w >= uv.min[0] && (x + 0.5) / w <= uv.max[0] && (y + 0.5) / h >= uv.min[1] && (y + 0.5) / h <= uv.max[1] : () => true;
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 3) if (inside(x, y) && edit(data, i)) n++;
    t.setImage(new Uint8Array(await sharp(data, { raw: { width: info.width, height: info.height, channels: 3 } }).png().toBuffer())).setMimeType('image/png');
  }
  if (!n) throw new Error(`${op}: no texel matched`);
}

function hsv(r, g, b) {
  const v = Math.max(r, g, b), c = v - Math.min(r, g, b);
  const h = !c ? 0 : v === r ? ((g - b) / c + 6) % 6 : v === g ? (b - r) / c + 2 : (r - g) / c + 4;
  return [h * 60, v ? c / v : 0, v / 255];
}

// Calls fn(primitive, [vertex x 3]) for each triangle of an unwelded document.
function eachFace(doc, fn) {
  for (const mesh of doc.getRoot().listMeshes()) for (const prim of mesh.listPrimitives()) {
    const n = prim.getAttribute('POSITION').getCount();
    for (let i = 0; i < n; i += 3) fn(prim, [i, i + 1, i + 2]);
  }
}

// Connected components of a primitive, joined by position because Meshy splits vertices at UV seams.
function components(prim) {
  const P = prim.getAttribute('POSITION'), I = prim.getIndices(), ids = new Map(), id = [], p = [];
  for (let i = 0; i < P.getCount(); i++) {
    const k = P.getElement(i, p).map((v) => v.toFixed(5)).join();
    if (!ids.has(k)) ids.set(k, ids.size);
    id.push(ids.get(k));
  }
  const parent = [...ids.values()];
  const find = (x) => { while (parent[x] !== x) x = parent[x] = parent[parent[x]]; return x; };
  const idx = [...I.getArray()];
  for (let t = 0; t < idx.length; t += 3) { parent[find(id[idx[t]])] = find(id[idx[t + 1]]); parent[find(id[idx[t + 1]])] = find(id[idx[t + 2]]); }
  const out = new Map();
  for (let t = 0; t < idx.length; t += 3) {
    const root = find(id[idx[t]]);
    if (!out.has(root)) out.set(root, { tris: 0, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });
    const c = out.get(root);
    c.tris++;
    for (const v of idx.slice(t, t + 3)) P.getElement(v, p).forEach((x, a) => { c.min[a] = Math.min(c.min[a], x); c.max[a] = Math.max(c.max[a], x); });
  }
  return { idx, rootOf: (v) => find(id[v]), byRoot: out };
}

// Unit normal of a quad drawn as triangles 0-1-2 and 0-2-3; null when either has no area or the two do not face the same way.
function quadNormal([a, ...rest]) {
  const [b, c, d] = rest.map((p) => p.map((x, k) => x - a[k]));
  const unit = (e, f) => { const n = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]], len = Math.hypot(...n); return len > 1e-9 ? n.map((x) => x / len) : null; };
  const n = unit(b, c), m = unit(c, d);
  return n && m && n.reduce((t, x, k) => t + x * m[k], 0) > 0.999 ? n : null;
}

const OPS = {
  // Texels in the hue range (degrees; from > to wraps through 0) with at least minSaturation and minValue (HSV, 0-1) become `to`,
  // scaled by value / referenceValue (at most maxShade) to keep their shading.
  recolour: (doc, { match, to, referenceValue, maxShade }) => {
    const rgb = hexRgb(to), [from, till] = match.hue;
    return editTexels(doc, 'recolour', match, (d, i) => {
      const [h, s, v] = hsv(d[i], d[i + 1], d[i + 2]);
      if (v < match.minValue || s < match.minSaturation || !(from <= till ? h >= from && h <= till : h >= from || h <= till)) return false;
      const k = Math.min(v / referenceValue, maxShade);
      rgb.forEach((c, j) => { d[i + j] = Math.min(255, Math.round(c * k)); });
      return true;
    });
  },
  // Texels darker than maxLuma (0.30 R + 0.59 G + 0.11 B) become `to`; maxLuma 256 takes every texel, which only makes sense with match.uv.
  repaint: (doc, { match, to }) => {
    const rgb = hexRgb(to);
    return editTexels(doc, 'repaint', match, (d, i) => {
      if (!(0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2] < match.maxLuma)) return false;
      rgb.forEach((c, j) => { d[i + j] = c; });
      return true;
    });
  },
  // Every face wholly inside the box (m, after sizing) takes its colour from the single texel at `uv`; exactly `faces` faces must match.
  borrowTexel: async (doc, { match, uv, faces }) => {
    await doc.transform(unweld());
    let n = 0;
    eachFace(doc, (prim, v) => {
      const P = prim.getAttribute('POSITION');
      if (!v.every((i) => P.getElement(i, []).every((x, a) => x >= match.min[a] && x <= match.max[a]))) return;
      v.forEach((i) => prim.getAttribute('TEXCOORD_0').setElement(i, uv));
      n++;
    });
    if (n !== faces) throw new Error(`borrowTexel: expected ${faces} faces in the box, matched ${n}`);
  },
  // Vertex normals that are unusable or point away from their own face shade it black; they take the face normal instead.
  alignNormals: async (doc) => {
    await doc.transform(unweld());
    let n = 0;
    eachFace(doc, (prim, v) => {
      const N = prim.getAttribute('NORMAL'), [a, b, c] = v.map((i) => prim.getAttribute('POSITION').getElement(i, []));
      const e = b.map((x, k) => x - a[k]), f = c.map((x, k) => x - a[k]);
      const cross = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]], len = Math.hypot(...cross);
      if (!len) return;
      const face = cross.map((x) => x / len);
      for (const i of v) {
        const q = N.getElement(i, []);
        if (Math.hypot(...q) > 0.5 && q.reduce((t, x, k) => t + x * face[k], 0) > 0) continue;
        N.setElement(i, face);
        n++;
      }
    });
    if (!n) throw new Error('alignNormals: no normal needed it');
  },
  // Removes the components that `match` selects, which must be at least one and exactly `components` (default 1) with `tris` triangles in total; then recentres.
  // match is { belowY, reachesX }: wholly below belowY (m) and reaching past x = reachesX; or { min, max }: wholly inside the box (m, after sizing).
  dropComponent: async (doc, { match, tris, components: count = 1 }) => {
    if (doc.getRoot().listMeshes().some((m) => m.listPrimitives().some((p) => !p.getIndices()))) await doc.transform(weld()); // borrowTexel and alignNormals leave it unindexed
    const [mesh, ...more] = doc.getRoot().listMeshes(), prim = mesh.listPrimitives()[0];
    if (more.length || mesh.listPrimitives().length !== 1) throw new Error('dropComponent: needs a single mesh with one primitive');
    const { idx, rootOf, byRoot } = components(prim);
    const selected = match.min
      ? (c) => c.min.every((v, a) => v >= match.min[a]) && c.max.every((v, a) => v <= match.max[a])
      : (c) => c.max[1] < match.belowY && c.min[0] < match.reachesX;
    const hits = [...byRoot].filter(([, c]) => selected(c));
    if (!hits.length) throw new Error('dropComponent: no component matched');
    if (hits.length !== count || hits.reduce((n, [, c]) => n + c.tris, 0) !== tris) throw new Error(`dropComponent: expected ${count} component(s) with ${tris} triangles in total, matched [${hits.map(([, c]) => c.tris)}]`);
    const drop = new Set(hits.map(([root]) => root));
    const keep = [];
    for (let t = 0; t < idx.length; t += 3) if (!drop.has(rootOf(idx[t]))) keep.push(idx[t], idx[t + 1], idx[t + 2]);
    const indices = prim.getIndices();
    indices.setArray(new (indices.getArray().constructor)(keep));
    compactPrimitive(prim);
    const { min, max } = getBounds(doc.getRoot().listScenes()[0]);
    transformMesh(mesh, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -(min[0] + max[0]) / 2, -min[1], -(min[2] + max[2]) / 2, 1]);
    await doc.transform(prune());
  },
  // Closes a see-through gap between parts with a flat quad: two triangles over `corners` (four points in order around it; m, after sizing),
  // coloured by the single texel at `uv`. The corners must lie inside the model's bounds, so the quad cannot change its size.
  addQuad: async (doc, { corners, uv }) => {
    const [mesh, ...more] = doc.getRoot().listMeshes(), prim = mesh.listPrimitives()[0];
    if (more.length || mesh.listPrimitives().length !== 1) throw new Error('addQuad: needs a single mesh with one primitive');
    const { min, max } = getBounds(doc.getRoot().listScenes()[0]);
    if (!corners.every((c) => c.every((v, a) => v >= min[a] && v <= max[a]))) throw new Error('addQuad: needs four corners inside the model bounds');
    const normal = quadNormal(corners);
    const verts = [0, 1, 2, 0, 2, 3].map((i) => corners[i]);
    const values = { POSITION: (i) => verts[i], NORMAL: () => normal, TEXCOORD_0: () => uv };
    const first = prim.getAttribute('POSITION').getCount();
    for (const semantic of prim.listSemantics()) {
      if (!values[semantic]) throw new Error(`addQuad: vertex attribute ${semantic} is not handled`);
      const acc = prim.getAttribute(semantic), old = acc.getArray(), grown = new old.constructor(old.length + verts.length * acc.getElementSize());
      grown.set(old);
      acc.setArray(grown);
      verts.forEach((_, i) => acc.setElement(first + i, values[semantic](i)));
    }
    const indices = prim.getIndices();
    if (indices) indices.setArray(Uint32Array.from([...indices.getArray(), ...verts.map((_, i) => first + i)]));
  },
};

const SIZE_TOLERANCE_M = 0.005; // simplifying a model over the triangle cap can move its bounds slightly

// Problem text when a finished GLB is not the size its sizing records, else null.
export function sizeProblem(doc, finalM) {
  const size = sizeOf(doc);
  return size.every((v, i) => Math.abs(v - finalM?.[i]) <= SIZE_TOLERANCE_M) ? null : `GLB measures ${size.map(round3)} m, the manifest's sizing.finalM says ${finalM}`;
}

const num = Number.isFinite;
const list = (n, min = -Infinity, max = Infinity) => (v) => Array.isArray(v) && v.length === n && v.every((x) => num(x) && x >= min && x <= max);
const uvPoint = list(2, 0, 1);
const count = (v) => Number.isInteger(v) && v > 0;
const optional = (test) => (v) => v === undefined || test(v);
const hex = (v) => /^#[0-9a-f]{6}$/i.test(v);
const uvBox = optional((v) => uvPoint(v?.min) && uvPoint(v?.max));
const BOX = { min: list(3), max: list(3) };
// The fields each op takes; a step with any other, missing or malformed field is refused.
const STEP_FIELDS = {
  recolour: { match: { hue: list(2, 0), minSaturation: num, minValue: num, uv: uvBox }, to: hex, referenceValue: (v) => num(v) && v > 0, maxShade: (v) => num(v) && v > 0 },
  repaint: { match: { maxLuma: num, uv: uvBox }, to: hex },
  borrowTexel: { match: BOX, uv: uvPoint, faces: count },
  alignNormals: {},
  dropComponent: { match: (m) => fieldProblems(m, m?.min || m?.max ? BOX : { belowY: num, reachesX: num }).length === 0, tris: count, components: optional(count) },
  addQuad: { corners: (v) => Array.isArray(v) && v.length === 4 && v.every(list(3)) && quadNormal(v) !== null, uv: uvPoint },
};

// Names of the fields of `o` that are unknown, missing or malformed for `spec` (a test per field, or a nested spec).
function fieldProblems(o, spec) {
  const unknown = Object.keys(o ?? {}).filter((k) => !Object.hasOwn(spec, k));
  return [...unknown, ...Object.entries(spec).flatMap(([k, t]) => (typeof t === 'function' ? (t(o?.[k]) ? [] : [k]) : fieldProblems(o?.[k], t).map((f) => `${k}.${f}`)))];
}

const SIZING_KEYS = ['method', 'targetM', 'scale', 'finalM', 'rotateXDeg', 'rotateYDeg', 'why'];
const isVec3 = (v) => Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n) && n > 0);

// Problems in a recorded recipe, as [field, why] pairs; empty means prepareDoc can repeat it.
export function recipeProblems({ sizing, localEdit }) {
  const out = [];
  if (sizing !== undefined) {
    if (!Object.hasOwn(FITS, sizing?.method ?? '')) out.push(['sizing.method', `must be one of ${Object.keys(FITS).map((k) => `"${k}"`).join(', ')}`]);
    for (const k of ['targetM', 'finalM']) if (!isVec3(sizing?.[k])) out.push([`sizing.${k}`, 'needs three numbers > 0 (metres)']);
    if (!(Number.isFinite(sizing?.scale) && sizing.scale > 0)) out.push(['sizing.scale', 'must be a number > 0']);
    for (const k of ['rotateXDeg', 'rotateYDeg']) if (sizing?.[k] !== undefined && !Number.isFinite(sizing[k])) out.push([`sizing.${k}`, 'optional; must be a number (degrees)']);
    for (const k of Object.keys(sizing ?? {})) if (!SIZING_KEYS.includes(k)) out.push([`sizing.${k}`, 'unknown field']);
  }
  if (localEdit !== undefined && sizing === undefined) out.push(['sizing', 'required with a localEdit, whose boxes are measured after sizing']);
  if (Array.isArray(localEdit?.steps)) for (const [i, s] of localEdit.steps.entries()) {
    const { op, ...fields } = s ?? {};
    if (!Object.hasOwn(OPS, op ?? '')) out.push(['localEdit.steps', `unknown op "${op}"`]);
    else for (const f of fieldProblems(fields, STEP_FIELDS[op])) out.push([`localEdit.steps[${i}].${f}`, `missing, unknown or malformed for ${op}`]);
  }
  return out;
}

// Applies the entry's sizing and local edits to a raw Meshy document. A recorded scale and finalM must match the result;
// a new asset may leave them out. Returns the sizing with both filled in.
export async function prepareDoc(doc, { sizing, localEdit }) {
  if (!sizing) throw new Error('the manifest entry has no "sizing" to apply');
  const scale = applySizing(doc, sizing);
  if (sizing.scale !== undefined && Math.abs(scale - sizing.scale) > 1e-4) throw new Error(`sizing.scale: this GLB needs ${scale.toFixed(4)}, the manifest records ${sizing.scale}; is it the recorded raw GLB?`);
  for (const step of localEdit?.steps ?? []) {
    if (!Object.hasOwn(OPS, step.op)) throw new Error(`unknown localEdit op "${step.op}"`);
    const { op, ...fields } = step, bad = fieldProblems(fields, STEP_FIELDS[op]);
    if (bad.length) throw new Error(`${op}: missing, unknown or malformed ${bad.join(', ')}`);
    await OPS[op](doc, step);
  }
  const got = sizeOf(doc).map(round3);
  if (sizing.finalM !== undefined && got.some((v, i) => Math.abs(v - sizing.finalM[i]) > 0.0011)) throw new Error(`prepared size ${got} m, the manifest records ${sizing.finalM}`);
  return { ...sizing, scale: sizing.scale ?? +scale.toFixed(4), finalM: sizing.finalM ?? got };
}

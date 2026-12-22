// Shared paths, caps, glTF stats and manifest validation for iso:optimize / iso:bake / iso:check.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import { recipeProblems } from './prepare.mjs';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const DEFAULT_ASSETS_DIR = join(REPO_ROOT, 'assets/iso/props');
export const DEFAULT_SPRITES_DIR = join(REPO_ROOT, 'public/iso/props');
export const CAPS = Object.freeze({ maxTris: 3000, maxTexture: 1024, maxBytes: 1_000_000 }); // "1 MB" is decimal: a file of exactly 1,000,000 B fails
export const FACINGS = [0, 90, 180, 270];
export const DPRS = [1, 2];
const DEFAULT_FRAME = Object.freeze({ w: 256, h: 256, anchorY: 190 });
const MAX_FRAME = 1024; // bounds the page-side pixel buffers a manifest can ask for
export const ID_RE = /^[a-z0-9][a-z0-9-]*$/;

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
export const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
export const writeJson = (path, obj) => writeFileSync(path, `${JSON.stringify(obj, null, 2)}\n`);
export const frameKey = (deg, dpr) => `${deg}@${dpr}`;
export const framePath = (id, deg, dpr) => `${id}/${deg}@${dpr}x.png`;

// Every sprite one asset must have, with the size and base-centre anchor each must carry. Bake writes from it and check compares against it.
export const frameSpecs = (id, frame) =>
  DPRS.flatMap((dpr) => FACINGS.map((deg) => ({ deg, dpr, key: frameKey(deg, dpr), src: framePath(id, deg, dpr), w: frame.w * dpr, h: frame.h * dpr, anchor: { x: (frame.w / 2) * dpr, y: frame.anchorY * dpr } })));

// Cap breaches for any subset of { bytes, tris, texture } (a missing key is not checked).
export const capProblems = ({ bytes, tris, texture }) => [
  ...(bytes >= CAPS.maxBytes ? [`GLB is ${bytes} B, must be under ${CAPS.maxBytes}`] : []),
  ...(tris > CAPS.maxTris ? [`${tris} triangles, cap ${CAPS.maxTris}`] : []),
  ...(texture > CAPS.maxTexture ? [`texture ${texture}px, cap ${CAPS.maxTexture}`] : []),
];

export async function makeIO() {
  await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);
  return new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
}

const MODE_STRIP = 5, MODE_FAN = 6;

// Triangles drawn by one mesh: lists, strips (n - 2) and fans (n - 2); points and lines draw none.
function meshTris(mesh) {
  let tris = 0;
  for (const prim of mesh.listPrimitives()) {
    const n = (prim.getIndices() ?? prim.getAttribute('POSITION')).getCount();
    const mode = prim.getMode();
    tris += mode === 4 ? n / 3 : mode === MODE_STRIP || mode === MODE_FAN ? Math.max(0, n - 2) : 0;
  }
  return tris;
}

// Triangles as drawn (a mesh used by two nodes, or GPU-instanced n times, counts that many times) and the largest texture edge.
export function glbStats(doc) {
  const root = doc.getRoot();
  let tris = 0;
  const drawn = (node) => meshTris(node.getMesh()) * (node.getExtension('EXT_mesh_gpu_instancing')?.listAttributes()[0]?.getCount() ?? 1);
  if (root.listScenes().length) for (const scene of root.listScenes()) scene.traverse((node) => { if (node.getMesh()) tris += drawn(node); });
  else for (const mesh of root.listMeshes()) tris += meshTris(mesh);
  const texture = Math.max(0, ...doc.getRoot().listTextures().map((t) => Math.max(...(t.getSize() ?? [0, 0]))));
  return { tris, texture };
}

const isInt = (n) => Number.isInteger(n) && n >= 0;
const isPos = (n) => Number.isInteger(n) && n >= 1;
const isStr = (s) => typeof s === 'string' && s.length > 0;
const isNum = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0;
// NFR-4: nothing that looks like a URL, a signed-URL parameter or an API key may reach the committed manifest.
const URLISH = /https?:\/\/|\bmsy_\w|\bBearer\s|[?&](Signature|Expires|X-Amz-[A-Za-z-]*|Key-Pair-Id)=/i;
const urlish = (v, path) => (typeof v === 'string' ? (URLISH.test(v) ? [path] : []) : v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => (URLISH.test(k) ? [`${path} key`] : urlish(x, `${path}.${k}`))) : []);
const gen = (o, f) => o && typeof o === 'object' && isStr(o.model) && isStr(o.taskId) && isNum(o.credits) && (f !== 'preview' || isInt(o.targetPolycount));

// Returns a list of "<path>: <problem>" strings; empty means the entry matches the tech-design schema.
export function validateEntry(id, e) {
  const errs = [];
  const bad = (field, why) => errs.push(`${id}.${field}: ${why}`);
  if (!e || typeof e !== 'object') return [`${id}: not an object`];
  if (!isStr(e.prompt)) bad('prompt', 'missing or not a non-empty string');
  if (e.negativePrompt !== null && typeof e.negativePrompt !== 'string') bad('negativePrompt', 'must be a string or null');
  if (!gen(e.preview, 'preview')) bad('preview', 'needs model, targetPolycount, taskId, credits');
  if (!gen(e.refine, 'refine')) bad('refine', 'needs model, taskId, credits');
  if (e.seed !== null && !isInt(e.seed)) bad('seed', 'must be an integer or null');
  if (!isPos(e.attempts)) bad('attempts', 'must be an integer >= 1');
  for (const k of ['raw', 'committed']) {
    const o = e[k];
    if (!o || !isInt(o.bytes) || !isInt(o.tris) || !isInt(o.texture)) bad(k, 'needs integer bytes, tris, texture');
  }
  if (!e.committed || !/^[0-9a-f]{64}$/.test(e.committed.sha256 ?? '')) bad('committed.sha256', 'missing or not a sha256 hex digest');
  if ((e.sizing !== undefined || e.raw?.sha256 !== undefined) && !/^[0-9a-f]{64}$/.test(e.raw?.sha256 ?? '')) bad('raw.sha256', 'a sized entry needs the sha256 of its raw GLB, so a rebuild can recognise it');
  const fp = e.footprint;
  if (!fp || !isPos(fp.w) || !isPos(fp.d)) bad('footprint', 'needs integer w and d >= 1 (tiles)');
  if (e.frame !== undefined) {
    const f = e.frame;
    if (!f || !isPos(f.w) || !isPos(f.h) || f.w > MAX_FRAME || f.h > MAX_FRAME || !isInt(f.anchorY) || f.anchorY >= f.h) bad('frame', `optional; needs integer w, h <= ${MAX_FRAME} and anchorY < h`);
  }
  if (e.mountHeightM !== undefined && !(isNum(e.mountHeightM) && e.mountHeightM > 0)) bad('mountHeightM', 'optional; must be a number > 0 (metres from the floor to the item centre)');
  if (e.localEdit !== undefined) {
    const { what, why, steps } = e.localEdit ?? {};
    if (!isStr(what) || !isStr(why) || !Array.isArray(steps) || !steps.length || !steps.every((s) => isStr(s?.op))) bad('localEdit', 'optional; needs what, why and at least one step with an op, so --prepare can repeat it');
  }
  if (e.retexture !== undefined && !isNum(e.retexture?.credits)) bad('retexture', 'optional; needs credits');
  if (e.discarded !== undefined && !(Array.isArray(e.discarded) && e.discarded.every((d) => isNum(d?.credits)))) bad('discarded', 'optional; must be a list of attempts, each with credits');
  for (const [field, why] of recipeProblems(e)) bad(field, why);
  return errs;
}

// Credits the entries account for: the kept tasks, a re-texture and discarded attempts.
export const recordedCredits = (assets) =>
  Object.values(assets ?? {}).reduce((n, e) => n + [e?.preview, e?.refine, e?.retexture, ...(Array.isArray(e?.discarded) ? e.discarded : [])].reduce((t, x) => t + (x?.credits ?? 0), 0), 0);

export function validateManifest(m) {
  if (!m || typeof m !== 'object') return ['manifest: not an object'];
  const errs = [];
  const { assets, ...top } = m;
  for (const p of [...urlish(top, 'manifest'), ...Object.entries(assets ?? {}).flatMap(([id, e]) => urlish(e, id))]) errs.push(`${p}: looks like a URL or signed token; the manifest records ids only (NFR-4)`);
  if (m.version !== 1) errs.push('manifest.version: must be 1');
  if (!isInt(m.creditCap)) errs.push('manifest.creditCap: missing or not an integer');
  if (!isInt(m.creditsSpent)) errs.push('manifest.creditsSpent: missing or not an integer');
  else {
    if (isInt(m.creditCap) && m.creditsSpent > m.creditCap) errs.push(`manifest.creditsSpent: ${m.creditsSpent} exceeds creditCap ${m.creditCap}`);
    const recorded = recordedCredits(m.assets);
    if (m.creditsSpent < recorded) errs.push(`manifest.creditsSpent: ${m.creditsSpent} is below the ${recorded} credits recorded on the assets`);
  }
  if (!m.assets || typeof m.assets !== 'object') errs.push('manifest.assets: missing');
  else for (const [id, e] of Object.entries(m.assets)) errs.push(...(ID_RE.test(id) ? validateEntry(id, e) : [`${id}: id must match ${ID_RE}`]));
  return errs;
}

export const frameOf = (entry) => ({ ...DEFAULT_FRAME, ...(entry.frame ?? {}) });

// `--flag value` pairs plus bare flags, into a plain object.
export function parseArgs(argv, boolFlags = []) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`unexpected argument: ${a}`);
    const k = a.slice(2);
    if (boolFlags.includes(k)) out[k] = true;
    else if (i + 1 < argv.length) out[k] = argv[++i];
    else throw new Error(`--${k} needs a value`);
  }
  return out;
}

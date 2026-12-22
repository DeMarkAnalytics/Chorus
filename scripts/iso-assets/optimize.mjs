// iso:optimize: raw Meshy GLB -> committed GLB (<= 3000 tris, textures <= 1024^2, < 1 MB) plus its manifest entry (FR-3, FR-4).
// Meshy v2 (checked 2026-12-12): target_polycount is native; texture_resolution only offers 2k/4k/8k, so the 1K cap is applied here.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import { dedup, prune, simplify, textureCompress, weld } from '@gltf-transform/functions';
import { CAPS, DEFAULT_ASSETS_DIR, ID_RE, capProblems, glbStats, makeIO, parseArgs, readJson, recordedCredits, sha256, validateManifest, writeJson } from './lib.mjs';
import { prepareDoc, sizeProblem } from './prepare.mjs';

const GEN_FIELDS = ['prompt', 'negativePrompt', 'preview', 'refine', 'seed', 'attempts'];
// Only these Meshy task fields are copied from --meta, so a raw task response cannot smuggle signed URLs into git.
const TASK_FIELDS = { preview: ['model', 'targetPolycount', 'taskId', 'credits', 'topology'], refine: ['model', 'taskId', 'credits', 'textureResolution', 'enablePbr', 'texturePrompt'] };
// Optional record fields: --meta may set them (null clears one), and a re-run without them keeps what the entry already has.
const KEEP_FIELDS = ['frame', 'mountHeightM', 'sizing', 'localEdit', 'meshyGlbBytes', 'promptSource', 'retexture', 'discarded', 'variantChange'];
// Fields that describe one Meshy model, so they never carry over to a new task unnoticed.
const MODEL_FIELDS = ['localEdit', 'retexture', 'meshyGlbBytes', 'variantChange'];
// A new preview task also has a new shape, so its prompt record and orientation are new too.
const SHAPE_FIELDS = ['prompt', 'negativePrompt', 'promptSource', 'seed', 'attempts'];
const pick = (o, keys) => (o && typeof o === 'object' ? Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]])) : o);

async function optimizeGlb(rawBuf, prepare) {
  const io = await makeIO();
  const doc = await io.readBinary(new Uint8Array(rawBuf));
  const raw = { bytes: rawBuf.length, ...glbStats(doc), ...(prepare ? { sha256: sha256(rawBuf) } : {}) };
  const sizing = prepare ? await prepareDoc(doc, prepare) : undefined;
  await MeshoptSimplifier.ready;
  await doc.transform(weld());
  for (const error of [0.01, 0.05, 0.2, 0.5]) {
    const { tris } = glbStats(doc);
    if (tris <= CAPS.maxTris) break;
    await doc.transform(simplify({ simplifier: MeshoptSimplifier, ratio: (CAPS.maxTris * 0.98) / tris, error }));
  }
  const opaque = doc.getRoot().listMaterials().every((m) => m.getAlphaMode() === 'OPAQUE');
  const resize = [CAPS.maxTexture, CAPS.maxTexture];
  await doc.transform(
    textureCompress({ encoder: sharp, resize, targetFormat: opaque ? 'jpeg' : 'png', quality: 85, slots: /^baseColor/ }),
    textureCompress({ encoder: sharp, resize, targetFormat: 'png', slots: /^(?!baseColor)/ }),
    dedup(),
    prune(),
  );
  const out = Buffer.from(await io.writeBinary(doc));
  const committed = { bytes: out.length, ...glbStats(doc), sha256: sha256(out) };
  return { glb: out, raw, committed, sizing, problems: [...capProblems(committed), ...(sizing ? [sizeProblem(doc, sizing.finalM)].filter(Boolean) : [])] };
}

export async function optimizeToManifest({ input, id, footprint, metaPath, creditsSpent, prepare = false, assetsDir = DEFAULT_ASSETS_DIR }) {
  if (!ID_RE.test(id ?? '')) throw new Error(`--id must match ${ID_RE}`);
  if (footprint !== undefined && !/^[1-9]\d*x[1-9]\d*$/.test(footprint)) throw new Error('--footprint must look like 2x1 (tiles, width x depth)');
  const manifestPath = join(assetsDir, 'manifest.json');
  const manifest = existsSync(manifestPath) ? readJson(manifestPath) : { version: 1, creditCap: 600, creditsSpent: 0, assets: {} };
  const prior = manifest.assets[id] ?? {};
  const meta = metaPath ? readJson(metaPath) : {};
  const fp = footprint ? (([w, d]) => ({ w, d }))(footprint.split('x').map(Number)) : prior.footprint;
  if (!fp) throw new Error('--footprint WxD (tiles) is required for a new asset');
  const kept = Object.fromEntries(KEEP_FIELDS.map((k) => [k, k in meta ? meta[k] : prior[k]]).filter(([, v]) => v !== undefined && v !== null));
  // Without --prepare the GLB would lose the sizing and edits that the manifest goes on claiming.
  for (const k of ['sizing', 'localEdit']) if (kept[k] && !prepare) throw new Error(`${id} has a ${k} in its record: pass the raw Meshy GLB with --prepare to apply it`);
  const rawBuf = readFileSync(input);
  const sameTask = !meta.refine || meta.refine.taskId === prior.refine?.taskId;
  if (prepare && sameTask && prior.raw?.sha256 && prior.raw.sha256 !== sha256(rawBuf)) throw new Error(`${id}: --in is not the recorded raw GLB of task ${prior.refine?.taskId} (raw.sha256 differs)`);
  const isNew = (k) => Boolean(prior[k] && meta[k] && meta[k].taskId !== prior[k].taskId);
  const newShape = isNew('preview'), newTask = newShape || isNew('refine');
  if (newTask && prior.raw?.sha256 === sha256(rawBuf)) throw new Error(`${id}: --meta names a new Meshy task, but --in is still the old task's raw GLB (to correct a mistyped task id, edit manifest.json)`);
  const turned = ['rotateXDeg', 'rotateYDeg', 'why'].some((k) => prior.sizing?.[k] !== undefined);
  const perModel = [...MODEL_FIELDS, ...(newShape ? SHAPE_FIELDS : []), ...(newShape && turned ? ['sizing'] : [])];
  const stale = newTask ? perModel.filter((k) => (prior[k] ?? null) !== null && !(k in meta)) : [];
  if (stale.length) throw new Error(`${id}: --meta names a new Meshy task, so it must also give ${stale.join(', ')} (null drops an optional one)`);
  if (newTask && kept.sizing && !meta.sizing) kept.sizing = { ...kept.sizing, scale: undefined, finalM: undefined };
  // A replaced task was paid for too, and only the caller knows what it cost in total.
  if (newTask && creditsSpent === undefined) throw new Error(`${id}: --meta names a new Meshy task, so pass --credits-spent <total>`);
  const { glb, raw, committed, sizing, problems } = await optimizeGlb(rawBuf, prepare && kept);
  if (sizing) kept.sizing = sizing;
  if (problems.length) throw new Error(`${id}: ${problems.join('; ')}`);
  const entry = { ...Object.fromEntries(GEN_FIELDS.map((k) => [k, k in meta ? meta[k] : prior[k]])), raw, committed, footprint: fp };
  for (const [k, keys] of Object.entries(TASK_FIELDS)) entry[k] = pick(entry[k], keys);
  Object.assign(entry, kept);
  const assets = Object.fromEntries(Object.entries({ ...manifest.assets, [id]: entry }).sort(([a], [b]) => (a < b ? -1 : 1)));
  // Spend grows by what this run adds to the entries, and never drops; a caller that knows the true total passes it.
  const recorded = recordedCredits(assets);
  const added = Math.max(0, recorded - recordedCredits(manifest.assets));
  const next = { ...manifest, creditsSpent: creditsSpent ?? Math.max(manifest.creditsSpent + added, recorded), assets };
  const errs = validateManifest(next);
  if (errs.length) throw new Error(`manifest would be invalid (pass --meta with the generation record):\n  ${errs.join('\n  ')}`);
  mkdirSync(assetsDir, { recursive: true });
  writeFileSync(join(assetsDir, `${id}.glb`), glb);
  writeJson(manifestPath, next);
  return { entry, manifestPath };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const a = parseArgs(process.argv.slice(2), ['prepare']);
    if (!a.in || !a.id) throw new Error('usage: iso:optimize --in <raw.glb> --id <id> [--footprint WxD] [--meta <generation.json>] [--credits-spent <total>] [--prepare] [--assets <dir>]');
    const { entry } = await optimizeToManifest({ input: resolve(a.in), id: a.id, footprint: a.footprint, metaPath: a.meta && resolve(a.meta), creditsSpent: a['credits-spent'] === undefined ? undefined : Number(a['credits-spent']), prepare: a.prepare, assetsDir: a.assets ? resolve(a.assets) : DEFAULT_ASSETS_DIR });
    console.log(`${a.id}: ${entry.raw.bytes} B / ${entry.raw.tris} tris / ${entry.raw.texture}px -> ${entry.committed.bytes} B / ${entry.committed.tris} tris / ${entry.committed.texture}px`);
  } catch (err) {
    console.error(`iso:optimize failed: ${err.message}`);
    process.exitCode = 1;
  }
}

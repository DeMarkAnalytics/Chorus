// iso:optimize: raw Meshy GLB -> committed GLB (<= 3000 tris, textures <= 1024^2, < 1 MB) plus its manifest entry (FR-3, FR-4).
// Meshy v2 (checked 2026-12-12): target_polycount is native; texture_resolution only offers 2k/4k/8k, so the 1K cap is applied here.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import { dedup, prune, simplify, textureCompress, weld } from '@gltf-transform/functions';
import { CAPS, DEFAULT_ASSETS_DIR, ID_RE, capProblems, glbStats, makeIO, parseArgs, readJson, sha256, validateManifest, writeJson } from './lib.mjs';

const GEN_FIELDS = ['prompt', 'negativePrompt', 'preview', 'refine', 'seed', 'attempts'];
// Only these Meshy task fields are copied from --meta, so a raw task response cannot smuggle signed URLs into git.
const TASK_FIELDS = { preview: ['model', 'targetPolycount', 'taskId', 'credits'], refine: ['model', 'taskId', 'credits'] };
const pick = (o, keys) => (o && typeof o === 'object' ? Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]])) : o);

async function optimizeGlb(rawBuf) {
  const io = await makeIO();
  const doc = await io.readBinary(new Uint8Array(rawBuf));
  const raw = { bytes: rawBuf.length, ...glbStats(doc) };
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
  return { glb: out, raw, committed, problems: capProblems(committed) };
}

export async function optimizeToManifest({ input, id, footprint, metaPath, creditsSpent, assetsDir = DEFAULT_ASSETS_DIR }) {
  if (!ID_RE.test(id ?? '')) throw new Error(`--id must match ${ID_RE}`);
  if (footprint !== undefined && !/^[1-9]\d*x[1-9]\d*$/.test(footprint)) throw new Error('--footprint must look like 2x1 (tiles, width x depth)');
  const manifestPath = join(assetsDir, 'manifest.json');
  const manifest = existsSync(manifestPath) ? readJson(manifestPath) : { version: 1, creditCap: 600, creditsSpent: 0, assets: {} };
  const prior = manifest.assets[id] ?? {};
  const meta = metaPath ? readJson(metaPath) : {};
  const fp = footprint ? (([w, d]) => ({ w, d }))(footprint.split('x').map(Number)) : prior.footprint;
  if (!fp) throw new Error('--footprint WxD (tiles) is required for a new asset');
  const { glb, raw, committed, problems } = await optimizeGlb(readFileSync(input));
  if (problems.length) throw new Error(`${id}: ${problems.join('; ')}`);
  const entry = { ...Object.fromEntries(GEN_FIELDS.map((k) => [k, k in meta ? meta[k] : prior[k]])), raw, committed, footprint: fp };
  for (const [k, keys] of Object.entries(TASK_FIELDS)) entry[k] = pick(entry[k], keys);
  for (const k of ['frame', 'mountHeightM']) if (meta[k] ?? prior[k]) entry[k] = meta[k] ?? prior[k];
  const assets = Object.fromEntries(Object.entries({ ...manifest.assets, [id]: entry }).sort(([a], [b]) => (a < b ? -1 : 1)));
  const recorded = Object.values(assets).reduce((n, e) => n + (e.preview?.credits ?? 0) + (e.refine?.credits ?? 0), 0);
  // Failed attempts cost credits too, so a caller that knows the true total passes it; otherwise spend never drops below what the entries record.
  const next = { ...manifest, creditsSpent: creditsSpent ?? Math.max(manifest.creditsSpent, recorded), assets };
  const errs = validateManifest(next);
  if (errs.length) throw new Error(`manifest would be invalid (pass --meta with the generation record):\n  ${errs.join('\n  ')}`);
  mkdirSync(assetsDir, { recursive: true });
  writeFileSync(join(assetsDir, `${id}.glb`), glb);
  writeJson(manifestPath, next);
  return { entry, manifestPath };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const a = parseArgs(process.argv.slice(2));
    if (!a.in || !a.id) throw new Error('usage: iso:optimize --in <raw.glb> --id <id> [--footprint WxD] [--meta <generation.json>] [--credits-spent <total>] [--assets <dir>]');
    const { entry } = await optimizeToManifest({ input: resolve(a.in), id: a.id, footprint: a.footprint, metaPath: a.meta && resolve(a.meta), creditsSpent: a['credits-spent'] === undefined ? undefined : Number(a['credits-spent']), assetsDir: a.assets ? resolve(a.assets) : DEFAULT_ASSETS_DIR });
    console.log(`${a.id}: ${entry.raw.bytes} B / ${entry.raw.tris} tris / ${entry.raw.texture}px -> ${entry.committed.bytes} B / ${entry.committed.tris} tris / ${entry.committed.texture}px`);
  } catch (err) {
    console.error(`iso:optimize failed: ${err.message}`);
    process.exitCode = 1;
  }
}

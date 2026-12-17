// Character GLB optimize: raw Meshy character GLB (rigged or animated) -> committed GLB under 1 MB.
// Unlike iso:optimize (props), it never simplifies or welds: the mesh is skinned, and changing its vertices
// would break the skin weights. It only resizes textures to at most 1024 px and prunes unused data, so the
// skeleton, skin and animation stay exactly as Meshy produced them.
//
//   node scripts/iso-assets/optimize-character.mjs --in <raw.glb> --out <committed.glb>
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { dedup, prune, textureCompress } from '@gltf-transform/functions';
import { CAPS, glbStats, makeIO, parseArgs, sha256 } from './lib.mjs';

export async function optimizeCharacterGlb(rawBuf) {
  const io = await makeIO();
  const doc = await io.readBinary(new Uint8Array(rawBuf));
  const before = { bytes: rawBuf.length, ...glbStats(doc) };
  const counts = (d) => {
    const r = d.getRoot();
    return { skins: r.listSkins().length, joints: r.listSkins()[0]?.listJoints().length ?? 0, animations: r.listAnimations().length };
  };
  const shape = counts(doc);
  const opaque = doc.getRoot().listMaterials().every((m) => m.getAlphaMode() === 'OPAQUE');
  const resize = [CAPS.maxTexture, CAPS.maxTexture];
  await doc.transform(
    textureCompress({ encoder: sharp, resize, targetFormat: opaque ? 'jpeg' : 'png', quality: 85, slots: /^baseColor/ }),
    textureCompress({ encoder: sharp, resize, targetFormat: 'png', slots: /^(?!baseColor)/ }),
    dedup(),
    prune({ keepLeaves: true }),
  );
  const out = Buffer.from(await io.writeBinary(doc));
  const after = { bytes: out.length, ...glbStats(doc), sha256: sha256(out) };
  const problems = [];
  if (after.bytes >= CAPS.maxBytes) problems.push(`${after.bytes} B >= ${CAPS.maxBytes} B`);
  if (after.tris !== before.tris) problems.push(`triangle count changed ${before.tris} -> ${after.tris}`);
  const kept = counts(doc);
  for (const k of Object.keys(shape)) if (kept[k] !== shape[k]) problems.push(`${k} changed ${shape[k]} -> ${kept[k]}`);
  return { glb: out, before, after: { ...after, ...kept }, problems };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.in || !args.out) throw new Error('usage: --in <raw.glb> --out <committed.glb>');
  const { glb, before, after, problems } = await optimizeCharacterGlb(readFileSync(args.in));
  if (problems.length) {
    console.error(`${args.in}: ${problems.join('; ')}`);
    process.exit(1);
  }
  writeFileSync(args.out, glb);
  console.log(JSON.stringify({ out: args.out, before, after }));
}

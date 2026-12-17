// Character GLB optimize: raw Meshy character GLB (rigged or animated) -> committed GLB under 1 MB.
// Unlike iso:optimize (props), it never simplifies or welds: the mesh is skinned, and changing its vertices
// would break the skin weights. It only resizes textures to at most 1024 px and prunes unused data, so the
// skeleton, skin and animation stay exactly as Meshy produced them.
//
// --lift-grey <0-255> brightens the neutral-grey (clothing) texels of the base-colour texture so their mean
// lands on that value, keeping their relative shading. The tint mask multiplies each agent's colour over the
// clothing, so a mid-grey albedo would halve every tint. Meshy's meshy-7 texture returned ~#808080 for a
// #D9D9D9 prompt, hence the lift. Saturated (skin) and dark (hair, shoes) texels are left alone, with a soft
// ramp at the thresholds so no seam appears where clothing meets skin or shoes.
//
//   node scripts/iso-assets/optimize-character.mjs --in <raw.glb> --out <committed.glb> [--lift-grey 217]
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { dedup, prune, textureCompress } from '@gltf-transform/functions';
import { CAPS, glbStats, makeIO, parseArgs, sha256 } from './lib.mjs';

const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
// Weight of a texel in the clothing cluster: 1 for a neutral mid-to-light grey, 0 for saturated or dark texels.
const greyWeight = (r, g, b) => {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), sat = mx ? (mx - mn) / mx : 0, lum = (r + g + b) / 3;
  return smoothstep(55, 85, lum) * (1 - smoothstep(0.1, 0.2, sat));
};

// Returns the lifted image plus the clothing-cluster mean before and after (texels with weight 1).
export async function liftGrey(image, target) {
  const { data, info } = await sharp(Buffer.from(image)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const mean = (px) => {
    let sum = 0, n = 0;
    for (let i = 0; i < px.length; i += 3) if (greyWeight(px[i], px[i + 1], px[i + 2]) === 1) { sum += (px[i] + px[i + 1] + px[i + 2]) / 3; n++; }
    return n ? sum / n : 0;
  };
  const m = mean(data);
  if (!m) return { image, meanBefore: 0, meanAfter: 0, scale: 1 };
  const scale = target / m;
  const out = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i += 3) {
    const f = 1 + greyWeight(data[i], data[i + 1], data[i + 2]) * (scale - 1);
    for (let c = 0; c < 3; c++) out[i + c] = Math.min(255, Math.round(data[i + c] * f));
  }
  const png = await sharp(out, { raw: { width: info.width, height: info.height, channels: 3 } }).png().toBuffer();
  return { image: new Uint8Array(png), meanBefore: Math.round(m), meanAfter: Math.round(mean(out)), scale: +scale.toFixed(4) };
}

export async function optimizeCharacterGlb(rawBuf, { liftGreyTo } = {}) {
  const io = await makeIO();
  const doc = await io.readBinary(new Uint8Array(rawBuf));
  const before = { bytes: rawBuf.length, ...glbStats(doc) };
  let lift = null;
  if (liftGreyTo !== undefined) {
    if (!(liftGreyTo > 0 && liftGreyTo <= 255)) throw new Error('--lift-grey must be 1-255');
    const textures = new Set(doc.getRoot().listMaterials().map((m) => m.getBaseColorTexture()).filter(Boolean));
    for (const tex of textures) {
      const r = await liftGrey(tex.getImage(), liftGreyTo);
      tex.setImage(r.image).setMimeType('image/png');
      lift = { target: liftGreyTo, meanBefore: r.meanBefore, meanAfter: r.meanAfter, scale: r.scale };
    }
  }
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
  return { glb: out, before, after: { ...after, ...kept }, lift, problems };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.in || !args.out) throw new Error('usage: --in <raw.glb> --out <committed.glb> [--lift-grey 217]');
  const liftGreyTo = args['lift-grey'] === undefined ? undefined : Number(args['lift-grey']);
  const { glb, before, after, lift, problems } = await optimizeCharacterGlb(readFileSync(args.in), { liftGreyTo });
  if (problems.length) {
    console.error(`${args.in}: ${problems.join('; ')}`);
    process.exit(1);
  }
  writeFileSync(args.out, glb);
  console.log(JSON.stringify({ out: args.out, before, after, lift }));
}

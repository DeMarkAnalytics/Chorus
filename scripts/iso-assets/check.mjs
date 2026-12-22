// iso:check (PRD FR-7): GLB caps, manifest fields, every asset x facing x DPR sprite, and a re-bake that must not change one PNG byte.
// The contact sheet holds rendered text and is never compared.
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_ASSETS_DIR, DEFAULT_SPRITES_DIR, DPRS, FACINGS, ID_RE, capProblems, frameOf, frameSpecs, glbStats, makeIO, parseArgs, readJson, sha256, validateManifest } from './lib.mjs';
import { CAMERA } from './camera.mjs';
import { bakeProps } from './bake.mjs';
import { sizeProblem } from './prepare.mjs';

export async function checkProps({ assetsDir = DEFAULT_ASSETS_DIR, spritesDir = DEFAULT_SPRITES_DIR, rebake = true } = {}) {
  const errors = [];
  const notes = [];
  const fail = (m) => errors.push(m);
  const manifestPath = join(assetsDir, 'manifest.json');
  if (!existsSync(manifestPath)) return { ok: false, errors: [`${manifestPath}: missing`], notes, totals: null };
  const manifest = readJson(manifestPath);
  errors.push(...validateManifest(manifest));
  if (!manifest || typeof manifest !== 'object') return { ok: false, errors, notes, totals: null };
  const entries = Object.entries(manifest.assets ?? {}).filter(([id, e]) => ID_RE.test(id) && e && typeof e === 'object'); // bad ids and non-object entries are already reported and must never reach a path or a property read
  const io = await makeIO();
  const totals = { glbBytes: 0, spriteBytes: 0, assets: entries.length };

  for (const [id, e] of entries) {
    const glbPath = join(assetsDir, `${id}.glb`);
    if (!existsSync(glbPath)) { fail(`${id}: ${id}.glb is missing`); continue; }
    const buf = readFileSync(glbPath);
    totals.glbBytes += buf.length;
    const tooBig = capProblems({ bytes: buf.length });
    if (tooBig.length) { errors.push(...tooBig.map((m) => `${id}: ${m}`)); continue; } // not parsed: an oversized file could exhaust memory
    let stats = null, wrongSize = null;
    try { const doc = await io.readBinary(new Uint8Array(buf)); stats = glbStats(doc); if (e.sizing) wrongSize = sizeProblem(doc, e.sizing.finalM); } catch (err) { fail(`${id}: GLB does not parse (${err.message})`); }
    errors.push(...capProblems({ bytes: buf.length, ...stats }).map((m) => `${id}: ${m}`));
    if (!stats) continue;
    if (wrongSize) fail(`${id}: ${wrongSize}`);
    const c = e.committed ?? {};
    if (c.sha256 && c.sha256 !== sha256(buf)) fail(`${id}: GLB sha256 differs from the manifest`);
    if (c.bytes !== undefined && c.bytes !== buf.length) fail(`${id}: manifest says ${c.bytes} B, GLB is ${buf.length} B`);
    if (c.tris !== undefined && c.tris !== stats.tris) fail(`${id}: manifest says ${c.tris} triangles, GLB has ${stats.tris}`);
    if (c.texture !== undefined && c.texture !== stats.texture) fail(`${id}: manifest says texture ${c.texture}px, GLB has ${stats.texture}px`);
  }

  const spritesPath = join(spritesDir, 'sprites.json');
  if (!existsSync(spritesPath)) {
    fail(`${spritesPath}: missing (run iso:bake)`);
    return { ok: false, errors, notes, totals };
  }
  const sprites = readJson(spritesPath) ?? {};
  const want = { camera: { elevation: CAMERA.elevationDeg, yaw: CAMERA.yawDeg, pxPerMetre: CAMERA.pxPerMetre }, dprs: DPRS, facings: FACINGS };
  for (const k of Object.keys(want)) if (JSON.stringify(sprites[k]) !== JSON.stringify(want[k])) fail(`sprites.json ${k} is ${JSON.stringify(sprites[k])}, expected ${JSON.stringify(want[k])} (stale bake?)`);
  if (sprites.bake?.override) fail('sprites.json was baked with a CHROME_PATH override; re-bake in the pinned environment (override bakes are never byte-compared)');
  for (const [id, e] of entries) {
    const frame = frameOf(e);
    const rec = sprites.props?.[id];
    if (!rec) { fail(`${id}: not in sprites.json`); continue; }
    if (rec.footprint?.w !== e.footprint?.w || rec.footprint?.d !== e.footprint?.d) fail(`${id}: sprites.json footprint differs from the manifest`);
    if (rec.mountHeightM !== e.mountHeightM) fail(`${id}: sprites were baked at mountHeightM ${rec.mountHeightM}, the manifest says ${e.mountHeightM} (re-run iso:bake)`);
    if (rec.glb !== e.committed?.sha256) fail(`${id}: sprites were baked from a different GLB than the manifest's (re-run iso:bake)`);
    for (const s of frameSpecs(id, frame)) {
      const f = rec.frames?.[s.key];
      if (!f) { fail(`${id}: sprites.json has no frame ${s.key}`); continue; }
      const file = join(spritesDir, s.src);
      if (!existsSync(file)) { fail(`${id}: sprite ${s.src} is missing`); continue; }
      const png = readFileSync(file);
      totals.spriteBytes += png.length;
      const hash = sha256(png);
      if (hash !== f.sha256) fail(`${id}: sprite ${s.src} bytes differ from sprites.json (${hash.slice(0, 12)} != ${String(f.sha256).slice(0, 12)})`);
      if (f.bytes !== png.length) fail(`${id}: sprites.json says ${s.src} is ${f.bytes} B, the file is ${png.length} B`);
      if (f.src !== s.src || f.w !== s.w || f.h !== s.h || f.anchor?.x !== s.anchor.x || f.anchor?.y !== s.anchor.y) fail(`${id}: frame ${s.key} size or anchor does not match the manifest frame`);
    }
  }
  for (const id of Object.keys(sprites.props ?? {})) if (!manifest.assets?.[id]) fail(`${id}: in sprites.json but not in the manifest`);
  if (existsSync(spritesDir)) for (const d of readdirSync(spritesDir)) if (statSync(join(spritesDir, d)).isDirectory() && !manifest.assets?.[d]) fail(`${d}/: sprite directory has no manifest entry`);

  // Only reached with every on-disk hash equal to sprites.json, so sprites.json is the committed reference.
  if (rebake && !errors.length) {
    if (process.env.CHROME_PATH) fail('CHROME_PATH is set; unset it to byte-compare in the pinned environment');
    else {
      const tmp = mkdtempSync(join(tmpdir(), 'iso-check-'));
      try {
        const again = await bakeProps({ assetsDir, outDir: tmp, sheetPath: null });
        for (const [id, rec] of Object.entries(again.props)) {
          for (const [key, f] of Object.entries(rec.frames)) if (sprites.props[id].frames[key].sha256 !== f.sha256) fail(`${id}: re-bake changed ${f.src}`);
        }
        if (again.bake.chromium !== sprites.bake?.chromium) notes.push(`committed bake used Chromium ${sprites.bake?.chromium}, this one ${again.bake.chromium}`);
      } catch (err) {
        fail(`re-bake failed: ${err.message}`);
      } finally { rmSync(tmp, { recursive: true, force: true }); }
    }
  }
  return { ok: !errors.length, errors, notes, totals };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const a = parseArgs(process.argv.slice(2), ['no-rebake']);
    const r = await checkProps({ assetsDir: a.assets ? resolve(a.assets) : DEFAULT_ASSETS_DIR, spritesDir: a.sprites ? resolve(a.sprites) : DEFAULT_SPRITES_DIR, rebake: !a['no-rebake'] });
    for (const m of r.errors) console.error(`FAIL ${m}`);
    for (const m of r.notes) console.error(`note: ${m}`);
    if (r.totals) console.log(`${r.totals.assets} assets, GLB ${r.totals.glbBytes} B, sprites ${r.totals.spriteBytes} B`);
    console.log(r.ok ? 'iso:check passed' : 'iso:check FAILED');
    process.exitCode = r.ok ? 0 : 1;
  } catch (err) {
    console.error(`iso:check failed: ${err.message}`);
    process.exitCode = 1;
  }
}

import { build } from 'esbuild';
import { gzipSync } from 'node:zlib';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { ROOT } from './serve.mjs';

mkdirSync(`${ROOT}dist`, { recursive: true });
const entries = { sprites: 'src/demo-sprites.js', live: 'src/demo-live.js', 'render-sprites': 'src/render-sprites-page.js' };
const sizes = {};
for (const [name, entry] of Object.entries(entries)) {
  await build({ entryPoints: [`${ROOT}${entry}`], bundle: true, minify: true, format: 'esm', target: 'es2022', legalComments: 'none', outfile: `${ROOT}dist/${name}.js` });
  const buf = readFileSync(`${ROOT}dist/${name}.js`);
  sizes[name] = { minBytes: buf.length, gzipBytes: gzipSync(buf, { level: 9 }).length };
}
writeFileSync(`${ROOT}dist/bundle-sizes.json`, JSON.stringify(sizes, null, 2));
console.table(sizes);

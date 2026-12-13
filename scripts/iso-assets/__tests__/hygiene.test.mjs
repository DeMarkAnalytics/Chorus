import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const TOOLING = ['three', 'playwright', '@gltf-transform/core', '@gltf-transform/functions', '@gltf-transform/extensions', 'meshoptimizer', 'sharp', 'fflate'];

function walk(dir, out = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(m?[jt]sx?)$/.test(n)) out.push(p);
  }
  return out;
}

describe('iso tooling stays out of the product (NFR-2, NFR-3)', () => {
  it('is exact-pinned devDependencies only', () => {
    for (const name of TOOLING) {
      expect(pkg.devDependencies[name], name).toMatch(/^\d+\.\d+\.\d+$/);
      expect(pkg.dependencies?.[name], name).toBeUndefined();
    }
  });

  it('is never imported by the app source', () => {
    const re = new RegExp(`from\\s+['"](${TOOLING.join('|')})(/[^'"]*)?['"]|import\\(['"](${TOOLING.join('|')})`);
    const offenders = walk(join(ROOT, 'src')).filter((f) => re.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('hard-codes no browser path in the scripts (the only source is CHROME_PATH)', () => {
    const re = /(\/usr\/(local\/)?bin\/|\/opt\/|\/snap\/|Program Files|\.app\/Contents)[^'"`\s]*chrom/i;
    const offenders = walk(join(ROOT, 'scripts/iso-assets')).filter((f) => !f.includes('__tests__') && re.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});

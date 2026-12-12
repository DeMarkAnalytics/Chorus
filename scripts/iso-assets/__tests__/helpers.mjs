import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FIXTURE = fileURLToPath(new URL('../__fixtures__/', import.meta.url));

// A scratch copy of the committed fixture tree, so a test can break it freely.
export function copyFixture() {
  const root = mkdtempSync(join(tmpdir(), 'iso-fixture-'));
  cpSync(FIXTURE, root, { recursive: true });
  return { root, assetsDir: join(root, 'assets'), spritesDir: join(root, 'sprites') };
}

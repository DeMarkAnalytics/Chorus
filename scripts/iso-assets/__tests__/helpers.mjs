import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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

export const editJson = (path, fn) => { const j = JSON.parse(readFileSync(path, 'utf8')); fn(j); writeFileSync(path, JSON.stringify(j, null, 2)); };

// Flips one byte inside the file's compressed body; returns the new bytes.
export function flipByte(path) {
  const bytes = readFileSync(path);
  bytes[bytes.length - 20] ^= 0xff;
  writeFileSync(path, bytes);
  return bytes;
}

import { describe, expect, it, vi } from 'vitest';
import { copyFixture } from './helpers.mjs';

vi.mock('../bake.mjs', () => ({ bakeProps: vi.fn(async () => { throw new Error('browser exploded'); }) }));

describe('iso:check when the re-bake itself fails', () => {
  it('reports a failure instead of crashing', async () => {
    const { checkProps } = await import('../check.mjs');
    const d = copyFixture();
    const r = await checkProps({ assetsDir: d.assetsDir, spritesDir: d.spritesDir, rebake: true });
    expect(r.ok).toBe(false);
    expect(r.errors).toEqual(['re-bake failed: browser exploded']);
  });
});

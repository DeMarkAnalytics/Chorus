import { describe, expect, it } from 'vitest';
import { Scene } from 'three';
import sharp from 'sharp';
import { CAMERA, addLights, makeCamera } from '../camera.mjs';
import { encodePng } from '../png.mjs';

describe('png encoder', () => {
  const rgba = Uint8Array.from({ length: 16 * 8 * 4 }, (_, i) => (i % 4 === 3 ? (i % 7 === 0 ? 0 : 255) : (i * 31) % 251));

  it('round-trips pixels, zeroing the colour of fully transparent ones', async () => {
    const { data, info } = await sharp(encodePng(16, 8, rgba)).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height, info.channels]).toEqual([16, 8, 4]);
    const want = Uint8Array.from(rgba);
    for (let i = 0; i < want.length; i += 4) if (want[i + 3] === 0) want[i] = want[i + 1] = want[i + 2] = 0;
    expect(Buffer.compare(data, Buffer.from(want))).toBe(0);
  });

  it('is byte-stable', () => {
    expect(encodePng(16, 8, rgba).equals(encodePng(16, 8, rgba))).toBe(true);
  });
});

describe('camera module', () => {
  it('exports the shared constants', () => {
    expect(CAMERA).toEqual({ elevationDeg: 30, yawDeg: 45, pxPerMetre: 180 });
  });

  it('puts the world origin at the frame anchor and scales pixel metadata by dpr', () => {
    const cam = makeCamera({ dpr: 2, frameW: 256, frameH: 256, anchorY: 190 });
    expect(cam.left).toBeCloseTo(-128 / 180);
    expect(cam.right).toBeCloseTo(128 / 180);
    expect(cam.top).toBeCloseTo(190 / 180);
    expect(cam.bottom).toBeCloseTo(-66 / 180);
    expect(cam.userData).toMatchObject({ pxPerMetre: 360, widthPx: 512, heightPx: 512, anchorPx: { x: 256, y: 380 } });
  });

  it('adds an ambient and a directional light', () => {
    const scene = addLights(new Scene());
    expect(scene.children.map((c) => c.type).sort()).toEqual(['AmbientLight', 'DirectionalLight']);
  });
});

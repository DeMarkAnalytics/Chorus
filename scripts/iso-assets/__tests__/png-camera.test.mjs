import { describe, expect, it } from 'vitest';
import { Color, Scene, Vector3 } from 'three';
import sharp from 'sharp';
import { CAMERA, LIGHTS, addLights, makeCamera } from '../camera.mjs';
import { sha256 } from '../lib.mjs';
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

  // A pinned digest: a fflate or encoder change that moves the bytes would silently re-hash every committed sprite.
  it('produces the pinned bytes for a fixed raster', () => {
    const px = new Uint8Array(8 * 8 * 4);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) px.set([x * 32, y * 32, (x * y * 9) & 255, (x + y) % 5 === 0 ? 0 : 255], (y * 8 + x) * 4);
    expect(sha256(encodePng(8, 8, px))).toBe('d549ec068e29479c30da1f7a05384b27887b0a2cea21880e924a7096869dd11e');
  });
});

describe('camera module', () => {
  it('exports the shared constants', () => {
    expect(CAMERA).toEqual({ elevationDeg: 30, yawDeg: 45, pxPerMetre: 180 });
  });

  it('puts the world origin at the frame anchor and sizes the render target by dpr', () => {
    const cam = makeCamera({ dpr: 2, frameW: 256, frameH: 256, anchorY: 190 });
    expect(cam.left).toBeCloseTo(-128 / 180);
    expect(cam.right).toBeCloseTo(128 / 180);
    expect(cam.top).toBeCloseTo(190 / 180);
    expect(cam.bottom).toBeCloseTo(-66 / 180);
    expect(cam.userData).toEqual({ widthPx: 512, heightPx: 512 });
  });

  it('adds the warm key at (-4, 8, 5) and a palette-coloured hemisphere fill, with no ambient light', () => {
    const scene = addLights(new Scene());
    expect(scene.children.map((c) => c.type).sort()).toEqual(['DirectionalLight', 'HemisphereLight']);
    const [fill, key] = [scene.children.find((c) => c.isHemisphereLight), scene.children.find((c) => c.isDirectionalLight)];
    expect([fill.color.getHexString(), fill.groundColor.getHexString()]).toEqual(['efe6d4', 'a39e93']);
    expect([key.color.getHexString(), ...key.position.toArray()]).toEqual(['fff4e0', -4, 8, 5]);
    expect(key.castShadow).toBe(false);
    expect(fill.intensity).toBe(LIGHTS.fill.intensity);
  });

  it('leaves a key-shadowed side face at about 70% of the key-lit one in linear light', () => {
    const lum = (c) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    const { key, fill } = LIGHTS;
    const side = lum(new Color(fill.sky).add(new Color(fill.ground)).multiplyScalar(0.5)) * fill.intensity; // a vertical face sees half sky, half ground
    const dir = new Vector3(...key.position).normalize();
    const ratio = side / (side + lum(new Color(key.color)) * key.intensity * dir.z); // the +z face is the one the key lights
    expect(ratio).toBeGreaterThan(0.68);
    expect(ratio).toBeLessThan(0.72);
  });
});

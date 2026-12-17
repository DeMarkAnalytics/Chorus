// Single source of the iso camera and lights; the prop bake and the characters render both import it.
import { DirectionalLight, HemisphereLight, OrthographicCamera } from 'three';

export const CAMERA = Object.freeze({ elevationDeg: 30, yawDeg: 45, pxPerMetre: 180 });

const el = (CAMERA.elevationDeg * Math.PI) / 180;
const yaw = (CAMERA.yawDeg * Math.PI) / 180;
const TO_CAM = [Math.cos(el) * Math.sin(yaw), Math.sin(el), Math.cos(el) * Math.cos(yaw)];

// frameW/frameH/anchorY are DPR-1 CSS px; the world origin lands at (frameW / 2, anchorY). `dpr` only sizes the render target (userData).
export function makeCamera({ dpr = 1, frameW, frameH, anchorY }) {
  const s = CAMERA.pxPerMetre;
  const originX = frameW / 2;
  const cam = new OrthographicCamera(-originX / s, (frameW - originX) / s, anchorY / s, -(frameH - anchorY) / s, 0.1, 100);
  cam.position.set(TO_CAM[0] * 20, TO_CAM[1] * 20, TO_CAM[2] * 20);
  cam.lookAt(0, 0, 0);
  cam.userData = { widthPx: frameW * dpr, heightPx: frameH * dpr };
  return cam;
}

// Warm key from the upper left plus a palette-coloured hemisphere fill (PRD "Isometric art direction", Lighting); no cast shadows.
export const LIGHTS = Object.freeze({
  key: { color: 0xfff4e0, intensity: 1.5, position: [-4, 8, 5] },
  fill: { sky: 0xefe6d4, ground: 0xa39e93, intensity: 2.8 },
});

// GTAO parameters for the bake page's AO pass, in metres (the camera is 180 px per metre); radius/blend are the tuned softness.
export const AO = Object.freeze({ radius: 0.25, distanceExponent: 1, thickness: 1, scale: 1, samples: 16, distanceFallOff: 1, blendIntensity: 0.8 });

export function addLights(scene) {
  scene.add(new HemisphereLight(LIGHTS.fill.sky, LIGHTS.fill.ground, LIGHTS.fill.intensity));
  const key = new DirectionalLight(LIGHTS.key.color, LIGHTS.key.intensity);
  key.position.set(...LIGHTS.key.position);
  scene.add(key);
  return scene;
}

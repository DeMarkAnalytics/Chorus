// Single source of the iso camera and lights; the prop bake and the characters render both import it.
import { AmbientLight, DirectionalLight, OrthographicCamera } from 'three';

export const CAMERA = Object.freeze({ elevationDeg: 30, yawDeg: 45, pxPerMetre: 180 });

const el = (CAMERA.elevationDeg * Math.PI) / 180;
const yaw = (CAMERA.yawDeg * Math.PI) / 180;
const TO_CAM = [Math.cos(el) * Math.sin(yaw), Math.sin(el), Math.cos(el) * Math.cos(yaw)];

// frameW/frameH/anchorY are DPR-1 CSS px; the world origin lands at (frameW / 2, anchorY). `dpr` only scales the pixel metadata.
export function makeCamera({ dpr = 1, frameW, frameH, anchorY }) {
  const s = CAMERA.pxPerMetre;
  const originX = frameW / 2;
  const cam = new OrthographicCamera(-originX / s, (frameW - originX) / s, anchorY / s, -(frameH - anchorY) / s, 0.1, 100);
  cam.position.set(TO_CAM[0] * 20, TO_CAM[1] * 20, TO_CAM[2] * 20);
  cam.lookAt(0, 0, 0);
  cam.userData = { dpr, pxPerMetre: s * dpr, widthPx: frameW * dpr, heightPx: frameH * dpr, anchorPx: { x: originX * dpr, y: anchorY * dpr } };
  return cam;
}

export function addLights(scene) {
  scene.add(new AmbientLight(0xffffff, 1.6));
  const sun = new DirectionalLight(0xfff4e0, 2.4);
  sun.position.set(-4, 8, 5);
  scene.add(sun);
  return scene;
}

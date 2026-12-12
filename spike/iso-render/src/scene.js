// three.js helpers shared by the sprite renderer and the live demo, so both use the same camera and lights.
import { AmbientLight, Box3, DirectionalLight, Group, OrthographicCamera, Scene, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { ELEVATION_DEG, PX_PER_M, TO_CAM, YAW_DEG } from './shared.js';

export { ELEVATION_DEG, YAW_DEG };

// Frustum puts world origin at pixel (originX, originY) of a width x height canvas.
export function makeCamera(width, height, originX, originY) {
  const s = PX_PER_M;
  const cam = new OrthographicCamera(-originX / s, (width - originX) / s, originY / s, -(height - originY) / s, 0.1, 100);
  cam.position.set(TO_CAM[0] * 20, TO_CAM[1] * 20, TO_CAM[2] * 20);
  cam.lookAt(0, 0, 0);
  return cam;
}

export function makeScene() {
  const scene = new Scene();
  scene.add(new AmbientLight(0xffffff, 1.6));
  const sun = new DirectionalLight(0xfff4e0, 2.4);
  sun.position.set(-4, 8, 5);
  scene.add(sun);
  return scene;
}

// Loads desk.glb, centres it on the origin in x/z and sits it on y=0.
export async function loadDesk(url) {
  const gltf = await new GLTFLoader().loadAsync(url);
  const box = new Box3().setFromObject(gltf.scene);
  const c = box.getCenter(new Vector3());
  gltf.scene.position.set(-c.x, -box.min.y, -c.z);
  const holder = new Group();
  holder.add(gltf.scene);
  return holder;
}

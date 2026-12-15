import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { PlaygroundCamera } from "../shared/playground-agent.ts";

export type StandardView = "front" | "right" | "top";

/** CatKit is Y-up: front looks down -Z, right down -X, top down -Y. */
export function createViewportNavigation(
  canvas: HTMLCanvasElement,
  perspective: THREE.PerspectiveCamera,
  onCamera: (camera: THREE.PerspectiveCamera | THREE.OrthographicCamera) => void,
  onProjection: (orthographic: boolean) => void,
  interrupt: () => void,
) {
  const orthographic = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 500);
  let camera: THREE.PerspectiveCamera | THREE.OrthographicCamera = perspective;
  const controls = new OrbitControls<THREE.PerspectiveCamera | THREE.OrthographicCamera>(
    camera,
    canvas,
  );
  controls.enableDamping = false;
  controls.minDistance = 0.02;
  controls.maxDistance = 200;
  controls.minZoom = 0.01;
  controls.maxZoom = 1000;
  controls.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.PAN };
  controls.target.set(0, 0.7, 0);
  controls.update();
  let aspect = 1;
  let halfHeight = 1;

  const resize = (width: number, height: number) => {
    aspect = width / height;
    perspective.aspect = aspect;
    perspective.updateProjectionMatrix();
    orthographic.left = -halfHeight * aspect;
    orthographic.right = halfHeight * aspect;
    orthographic.top = halfHeight;
    orthographic.bottom = -halfHeight;
    orthographic.updateProjectionMatrix();
  };
  const setOrthographic = (enabled: boolean, interruptMotion = true) => {
    if (enabled === (camera === orthographic)) return;
    if (interruptMotion) interrupt();
    const next = enabled ? orthographic : perspective;
    next.position.copy(camera.position);
    next.quaternion.copy(camera.quaternion);
    if (enabled) {
      halfHeight =
        camera.position.distanceTo(controls.target) *
        Math.tan(THREE.MathUtils.degToRad(perspective.fov / 2));
      orthographic.zoom = 1;
      resize(aspect, 1);
    } else {
      const distance =
        halfHeight / orthographic.zoom / Math.tan(THREE.MathUtils.degToRad(perspective.fov / 2));
      next.position.sub(controls.target).normalize().multiplyScalar(distance).add(controls.target);
    }
    camera = next;
    controls.object = next;
    controls.update();
    onCamera(next);
    onProjection(enabled);
  };
  const view = (name: StandardView, opposite = false) => {
    setOrthographic(true);
    interrupt();
    const direction =
      name === "front"
        ? new THREE.Vector3(0, 0, 1)
        : name === "right"
          ? new THREE.Vector3(1, 0, 0)
          : new THREE.Vector3(0, 1, 0);
    if (opposite) direction.negate();
    const distance = Math.max(camera.position.distanceTo(controls.target), 1);
    camera.position.copy(controls.target).addScaledVector(direction, distance);
    controls.update();
  };
  const frame = (box: THREE.Box3) => {
    if (box.isEmpty()) return;
    interrupt();
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const radius = Math.max(sphere.radius, 0.005) * 1.2;
    const direction = camera.position.clone().sub(controls.target).normalize();
    if (direction.lengthSq() === 0) direction.set(1, 1, 1).normalize();
    controls.target.copy(sphere.center);
    const halfFov = THREE.MathUtils.degToRad(perspective.fov / 2);
    const distance = radius / Math.sin(Math.min(halfFov, Math.atan(Math.tan(halfFov) * aspect)));
    camera.position.copy(sphere.center).addScaledVector(direction, distance);
    if (camera === orthographic) {
      halfHeight = radius / Math.min(aspect, 1);
      orthographic.zoom = 1;
      resize(aspect, 1);
    }
    controls.update();
  };
  const pointerDown = (event: PointerEvent) => {
    canvas.focus({ preventScroll: true });
    interrupt();
    controls.mouseButtons.MIDDLE =
      event.ctrlKey || event.metaKey ? THREE.MOUSE.DOLLY : THREE.MOUSE.ROTATE;
  };
  canvas.addEventListener("pointerdown", pointerDown, true);
  canvas.addEventListener("wheel", interrupt, { passive: true });
  return {
    controls,
    resize,
    view,
    frame,
    getCamera(): PlaygroundCamera {
      return {
        position: camera.position.toArray(),
        target: controls.target.toArray(),
        projection: camera === orthographic ? "orthographic" : "perspective",
        fov: perspective.fov,
        viewHeight:
          camera === orthographic
            ? (halfHeight * 2) / orthographic.zoom
            : camera.position.distanceTo(controls.target) *
              2 *
              Math.tan(THREE.MathUtils.degToRad(perspective.fov / 2)),
      };
    },
    setCamera(value: Partial<PlaygroundCamera>, interruptMotion = true) {
      const position = new THREE.Vector3(...(value.position ?? camera.position.toArray()));
      const target = new THREE.Vector3(...(value.target ?? controls.target.toArray()));
      if (position.distanceToSquared(target) < 0.000001)
        throw new Error("Camera position and target must be different.");
      if (interruptMotion) interrupt();
      if (value.fov !== undefined) {
        perspective.fov = value.fov;
        perspective.updateProjectionMatrix();
      }
      if (value.projection) setOrthographic(value.projection === "orthographic", interruptMotion);
      camera.position.copy(position);
      controls.target.copy(target);
      if (value.viewHeight !== undefined) {
        halfHeight = value.viewHeight / 2;
        orthographic.zoom = 1;
        resize(aspect, 1);
      }
      controls.update();
    },
    toggleProjection: () => setOrthographic(camera !== orthographic),
    dispose() {
      canvas.removeEventListener("pointerdown", pointerDown, true);
      canvas.removeEventListener("wheel", interrupt);
      controls.dispose();
    },
  };
}

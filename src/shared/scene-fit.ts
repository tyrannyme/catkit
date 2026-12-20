import { checkGroundContact } from "./scene-contact.ts";
import { checkGround } from "./ground.ts";
import type { Tile } from "./glb-edges.ts";
import { Euler, Quaternion, Vector3 } from "three";
import type { Spot } from "./glb-spots.ts";
import type { PlaygroundScene, SceneObject, SceneAttachment } from "./pack.ts";
import { GRID_TOLERANCE } from "./model-review.ts";
import { validateAttachments } from "./scene-shots.ts";

export type Spots = (modelId: string, part?: string) => readonly Spot[];
type Pose = Pick<SceneObject, "position" | "rotation" | "scale">;
const turn = (object: Pose) => new Quaternion().setFromEuler(new Euler(...object.rotation));
const angles = (q: Quaternion): SceneObject["rotation"] => {
  const e = new Euler().setFromQuaternion(q);
  return [e.x, e.y, e.z];
};
const reverse = new Quaternion(0, 1, 0, 0);
const tolerance = Math.PI / 360;
const kind = (name: string) => name.replace(/_(?:\d+|[FB]?[LR])$/, "");
export function worldSpot(object: Pose, spot: Spot) {
  const q = turn(object);
  return {
    position: new Vector3(...spot.position)
      .multiplyScalar(object.scale)
      .applyQuaternion(q)
      .add(new Vector3(...object.position)),
    rotation: q.multiply(new Quaternion(...spot.rotation)),
  };
}
function fit(parent: Pose, spot: Spot, scale: number, mate?: Spot) {
  const { position, rotation } = worldSpot(parent, spot);
  if (mate) {
    rotation.multiply(reverse).multiply(new Quaternion(...mate.rotation).invert());
    position.sub(new Vector3(...mate.position).multiplyScalar(scale).applyQuaternion(rotation));
  }
  return { position: position.toArray(), rotation: angles(rotation) };
}
function required(spots: Spots, { modelId: id, part }: SceneObject, name: string) {
  const found = spots(id, part).find((s) => s.name === name);
  if (!found) throw new Error("Missing spot " + name + " on model " + id);
  return found;
}
export function seat(parent: SceneObject, child: SceneObject, link: SceneAttachment, spots: Spots) {
  const target = required(spots, parent, link.spot);
  const mate = link.with ? required(spots, child, link.with) : undefined;
  return { ...child, ...fit(parent, target, child.scale, mate), attached: link };
}

const moved = (a: Pose, b: Pose) =>
  a.scale !== b.scale ||
  a.position.some((v, i) => v !== b.position[i]) ||
  a.rotation.some((v, i) => v !== b.rotation[i]);

/** Apply each parent's change once, from roots to leaves. Editing a child alone breaks its link. */
export function carryPieces(
  before: PlaygroundScene,
  scene: PlaygroundScene,
  spots?: Spots,
  reseat = false,
  joining = new Set<string>(),
) {
  if (scene.effects?.some((row) => row.attach)) {
    const remaining = new Set(scene.objects.map((o) => o.id));
    const removed = new Set(before.objects.filter((o) => !remaining.has(o.id)).map((o) => o.id));
    if (removed.size)
      scene = {
        ...scene,
        effects: scene.effects.filter((row) => !row.attach || !removed.has(row.attach.to)),
      };
  }
  if (!scene.objects.some((o) => o.attached)) return scene;
  const old = new Map(before.objects.map((o) => [o.id, o]));
  const current = new Map(scene.objects.map((o) => [o.id, o]));
  const children = new Map<string, SceneObject[]>();
  const queue: SceneObject[] = [];
  for (let object of scene.objects) {
    const link = object.attached;
    if (link && !current.has(link.to) && old.has(link.to) && !joining.has(object.id)) {
      object = { ...object };
      delete object.attached;
      current.set(object.id, object);
    }
    if (!object.attached) {
      queue.push(object);
      continue;
    }
    const list = children.get(object.attached.to) ?? [];
    list.push(object);
    children.set(object.attached.to, list);
  }
  validateAttachments([...current.values()]);
  for (const parent of queue) {
    const prior = old.get(parent.id);
    const changed = prior && moved(prior, parent);
    for (let child of children.get(parent.id) ?? []) {
      const link = child.attached!;
      const original = old.get(child.id);
      const edited = original && moved(original, child);
      if (spots && (joining.has(child.id) || reseat)) {
        child = seat(parent, child, link, spots);
      } else if (
        edited &&
        !changed &&
        link.to === original.attached?.to &&
        link.spot === original.attached.spot &&
        link.with === original.attached.with
      ) {
        child = { ...child };
        delete child.attached;
      } else if (prior && changed && !edited && original) {
        const delta = turn(parent).multiply(turn(prior).invert());
        const ratio = parent.scale / prior.scale;
        const position = new Vector3(...child.position)
          .sub(new Vector3(...prior.position))
          .applyQuaternion(delta)
          .multiplyScalar(ratio)
          .add(new Vector3(...parent.position));
        child = {
          ...child,
          position: position.toArray(),
          rotation: angles(delta.multiply(turn(child))),
          scale: child.scale * ratio,
        };
      }
      current.set(child.id, child);
      queue.push(child);
    }
  }
  return { ...scene, objects: scene.objects.map((o) => current.get(o.id)!) };
}

export function occupied(objects: SceneObject[], except?: string) {
  const taken = new Set<string>();
  for (const { attached, id } of objects)
    if (attached && id !== except) {
      taken.add(attached.to + "/" + attached.spot);
      if (attached.with) taken.add(id + "/" + attached.with);
    }
  return taken;
}

const distance = (d: number) =>
  d < 0.01 ? +(d * 1000).toFixed(2) + " mm" : +(d * 100).toFixed(2) + " cm";
const degrees = (r: number) => +((r * 180) / Math.PI).toFixed(2) + "°";
export function checkFit(
  objects: SceneObject[],
  spots: Spots,
  names: Map<string, string>,
  tiles?: Map<string, Tile>,
  floor?: (x: number, z: number) => number,
  contact?: { scene: PlaygroundScene; read: (id: string) => Uint8Array | undefined },
) {
  const issues: string[] = [];
  let count = 0;
  const warn = (message: string) => {
    count++;
    if (issues.length < 12) issues.push(message.slice(0, 320));
  };
  if (tiles) checkGround(objects, tiles, names, warn, floor);
  const byId = new Map(objects.map((o) => [o.id, o]));
  const labels = new Map<string, string>();
  const number = new Map<string, number>();
  for (const o of objects) {
    const n = (number.get(o.modelId) ?? 0) + 1;
    number.set(o.modelId, n);
    labels.set(o.id, (names.get(o.modelId) ?? o.modelId) + " " + n);
  }
  const taken = new Set<string>();
  for (const child of objects) {
    const link = child.attached;
    if (!link) continue;
    const parent = byId.get(link.to);
    const target = parent && spots(parent.modelId, parent.part).find((s) => s.name === link.spot);
    const mate = link.with
      ? spots(child.modelId, child.part).find((s) => s.name === link.with)
      : undefined;
    const label = labels.get(child.id);
    const on = link.spot + " on " + (labels.get(link.to) ?? link.to);
    for (const key of [
      link.to + "/" + link.spot,
      ...(link.with ? [child.id + "/" + link.with] : []),
    ]) {
      if (taken.has(key)) warn(label + " shares an occupied spot at " + on + ".");
      taken.add(key);
    }
    if (!parent || !target) {
      warn(label + " is missing " + on + ".");
      continue;
    }
    if (link.with && !mate) {
      warn(label + " is missing " + link.with + ".");
      continue;
    }
    const a = worldSpot(parent, target);
    const b = mate
      ? worldSpot(child, mate)
      : { position: new Vector3(...child.position), rotation: turn(child) };
    const gap = a.position.distanceTo(b.position);
    const angle = a.rotation.angleTo(mate ? b.rotation.multiply(reverse) : b.rotation);
    if (gap > GRID_TOLERANCE || angle > tolerance)
      warn(`${label} is ${gap > GRID_TOLERANCE ? distance(gap) : degrees(angle)} from ${on}.`);
    if (mate && kind(mate.name) !== kind(target.name))
      warn(`${label} joins unlike spots ${mate.name} and ${on}.`);
  }
  // Only open ends can close a chain. Visit each neighbouring cell once per end.
  const cells = new Map<
    string,
    Array<ReturnType<typeof worldSpot> & { id: string; name: string }>
  >();
  const radius = 0.25;
  for (const o of objects)
    for (const spot of spots(o.modelId, o.part)) {
      if (taken.has(o.id + "/" + spot.name)) continue;
      const frame = worldSpot(o, spot);
      const cell = frame.position.clone().divideScalar(radius).floor();
      const key = (x: number, y: number, z: number) =>
        [kind(spot.name), cell.x + x, cell.y + y, cell.z + z].join("/");
      for (let x = -1; x <= 1; x++)
        for (let y = -1; y <= 1; y++)
          for (let z = -1; z <= 1; z++) {
            for (const other of cells.get(key(x, y, z)) ?? []) {
              if (other.id === o.id) continue;
              const gap = frame.position.distanceTo(other.position);
              if (gap > radius) continue;
              const angle = frame.rotation.angleTo(other.rotation.clone().multiply(reverse));
              if (angle > Math.PI / 4 || (gap <= GRID_TOLERANCE && angle <= tolerance)) continue;
              warn(
                `${spot.name} on ${labels.get(o.id)} and ${other.name} on ${labels.get(other.id)} nearly meet, off by ${gap > GRID_TOLERANCE ? distance(gap) : degrees(angle)}.`,
              );
            }
          }
      const list = cells.get(key(0, 0, 0)) ?? [];
      list.push({ ...frame, id: o.id, name: spot.name });
      cells.set(key(0, 0, 0), list);
    }
  if (contact && tiles) checkGroundContact(contact.scene, tiles, contact.read, labels, warn);
  return { count, issues };
}

export type Snap = Pick<SceneObject, "position" | "rotation"> & { attached: SceneAttachment };

/** A moving piece may use its origin or one of its free ends, never its own descendants. */
export function nearestSpot(
  objects: SceneObject[],
  spotsFor: (o: SceneObject) => readonly Spot[],
  moving: Pose,
  source: readonly Spot[],
  id?: string,
): Snap | undefined {
  const taken = occupied(objects, id);
  const skip = new Set([id]);
  if (id) {
    const children = new Map<string, string[]>();
    for (const o of objects)
      if (o.attached) {
        const list = children.get(o.attached.to) ?? [];
        list.push(o.id);
        children.set(o.attached.to, list);
      }
    for (const parent of skip)
      if (parent) for (const child of children.get(parent) ?? []) skip.add(child);
  }
  const origins = source
    .filter((s) => !taken.has(id + "/" + s.name))
    .map((mate) => ({ mate, position: worldSpot(moving, mate).position }));
  const origin = new Vector3(...moving.position);
  let best: Snap | undefined;
  let radius = 0.3;
  for (const parent of objects) {
    if (parent.hidden || skip.has(parent.id)) continue;
    for (const spot of spotsFor(parent)) {
      if (taken.has(parent.id + "/" + spot.name)) continue;
      const target = worldSpot(parent, spot).position;
      const consider = (point: Vector3, mate?: Spot) => {
        const d = target.distanceTo(point);
        if (d >= radius) return;
        radius = d;
        best = {
          ...fit(parent, spot, moving.scale, mate),
          attached: { to: parent.id, spot: spot.name, ...(mate ? { with: mate.name } : {}) },
        };
      };
      for (const { mate, position } of origins) consider(position, mate);
      consider(origin);
    }
  }
  return best;
}

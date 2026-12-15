import { Euler, Quaternion, Vector3 } from "three";
import { z } from "zod";
import type { PlaygroundScene, SceneGroup, SceneObject } from "./pack.ts";

/**
 * Groups are one level deep: a named list on the scene, and `groupId` on each member.
 * A group has no transform or visibility of its own. Moving or hiding it moves or
 * hides its members, so captures and releases never need to know about groups.
 */

type Vector = [number, number, number];

/** A group name's length limit, as the scene schema checks it. */
export const maxGroupName = 80;

export const sceneGroupsSchema = z
  .array(
    z.object({
      id: z.string().min(1).max(100),
      name: z.string().trim().min(1).max(maxGroupName),
    }),
  )
  .max(1000);

/**
 * Drops groups without members and members' links to missing groups. A scene that never
 * had groups comes back unchanged, so older scenes save as they were.
 */
export function tidyGroups(scene: PlaygroundScene): PlaygroundScene {
  if (scene.groups === undefined && !scene.objects.some((object) => object.groupId !== undefined))
    return scene;
  const known = new Set((scene.groups ?? []).map((group) => group.id));
  const objects: SceneObject[] = scene.objects.map((object) => {
    if (object.groupId === undefined || known.has(object.groupId)) return object;
    const { groupId: _groupId, ...rest } = object;
    return rest;
  });
  const used = new Set(objects.map((object) => object.groupId));
  const groups = (scene.groups ?? []).filter((group) => used.has(group.id));
  const { groups: _groups, ...rest } = scene;
  return groups.length ? { ...rest, objects, groups } : { ...rest, objects };
}

/** "Group 3": the first number no group of the scene uses. */
export function nextGroupName(scene: PlaygroundScene): string {
  const names = new Set((scene.groups ?? []).map((group) => group.name.toLocaleLowerCase()));
  let index = 1;
  while (names.has(`group ${index}`)) index += 1;
  return `Group ${index}`;
}

/** Puts the objects in a new group, taking them out of any they were in. */
export function groupObjects(
  scene: PlaygroundScene,
  ids: readonly string[],
  name = nextGroupName(scene),
  id: string = crypto.randomUUID(),
): { scene: PlaygroundScene; groupId: string } {
  const members = new Set(ids);
  if (!scene.objects.some((object) => members.has(object.id)))
    throw new Error("Select objects to group.");
  const next = tidyGroups({
    ...scene,
    groups: [
      ...(scene.groups ?? []),
      { id, name: name.trim().slice(0, maxGroupName) || nextGroupName(scene) },
    ],
    objects: scene.objects.map((object) =>
      members.has(object.id) ? { ...object, groupId: id } : object,
    ),
  });
  return { scene: next, groupId: id };
}

/** Adds objects to an existing group. */
export function addToGroup(
  scene: PlaygroundScene,
  groupId: string,
  ids: readonly string[],
): PlaygroundScene {
  if (!scene.groups?.some((group) => group.id === groupId))
    throw new Error(`Unknown group: ${groupId}`);
  const members = new Set(ids);
  return tidyGroups({
    ...scene,
    objects: scene.objects.map((object) =>
      members.has(object.id) ? { ...object, groupId } : object,
    ),
  });
}

/** Takes the objects out of their groups; a group left empty goes. */
export function ungroupObjects(scene: PlaygroundScene, ids: readonly string[]): PlaygroundScene {
  const members = new Set(ids);
  return tidyGroups({
    ...scene,
    objects: scene.objects.map((object) => {
      if (!members.has(object.id) || object.groupId === undefined) return object;
      const { groupId: _groupId, ...rest } = object;
      return rest;
    }),
  });
}

export function renameGroup(
  scene: PlaygroundScene,
  groupId: string,
  name: string,
): PlaygroundScene {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("A group needs a name.");
  if (!scene.groups?.some((group) => group.id === groupId))
    throw new Error(`Unknown group: ${groupId}`);
  return {
    ...scene,
    groups: scene.groups.map((group) =>
      group.id === groupId ? { ...group, name: trimmed.slice(0, maxGroupName) } : group,
    ),
  };
}

export function groupMembers(scene: PlaygroundScene, groupId: string): SceneObject[] {
  return scene.objects.filter((object) => object.groupId === groupId);
}

/**
 * Copies the objects. Copies of a whole group form a new group named after it; copies
 * of some of a group's members join that group.
 */
export function duplicateObjects(
  scene: PlaygroundScene,
  ids: readonly string[],
  offset: Vector = [0.5, 0, 0.5],
): { scene: PlaygroundScene; ids: string[] } {
  const chosen = new Set(ids);
  const sources = scene.objects.filter((object) => chosen.has(object.id));
  const { groups, copiedGroups } = copyGroups(scene, ids);
  const newIds = new Map(sources.map((s) => [s.id, crypto.randomUUID()]));
  const copies = sources.map((source) => {
    const copy: SceneObject = {
      ...structuredClone(source),
      id: newIds.get(source.id)!,
      position: [
        source.position[0] + offset[0],
        source.position[1] + offset[1],
        source.position[2] + offset[2],
      ],
    };
    if (copy.attached) {
      const parent = newIds.get(copy.attached.to);
      if (parent) copy.attached.to = parent;
      else delete copy.attached;
    }
    const group = source.groupId && copiedGroups.get(source.groupId);
    if (group) copy.groupId = group;
    return copy;
  });
  return {
    scene: tidyGroups({
      ...scene,
      ...(groups.length ? { groups } : {}),
      objects: [...scene.objects, ...copies],
    }),
    ids: copies.map((copy) => copy.id),
  };
}

/**
 * The groups copies of `ids` belong in: a group copied whole gets a new group, named
 * "Name copy", for its copies; copies of part of a group stay in it. Returns the scene's
 * groups with the new ones, and each copied group's new id.
 */
export function copyGroups(
  scene: PlaygroundScene,
  ids: readonly string[],
): { groups: SceneGroup[]; copiedGroups: Map<string, string> } {
  const chosen = new Set(ids);
  const groups = [...(scene.groups ?? [])];
  const copiedGroups = new Map<string, string>();
  for (const group of scene.groups ?? []) {
    const members = groupMembers(scene, group.id);
    if (members.length && members.every((object) => chosen.has(object.id))) {
      const id = crypto.randomUUID();
      copiedGroups.set(group.id, id);
      groups.push({ id, name: copyName(group.name, groups) });
    }
  }
  return { groups, copiedGroups };
}

/** "Stall copy", then "Stall copy 2", cut short so it stays within the name limit. */
export function copyName(name: string, groups: readonly SceneGroup[]): string {
  const taken = new Set(groups.map((group) => group.name.toLocaleLowerCase()));
  const base = name.replace(/ copy( \d+)?$/i, "");
  const named = (suffix: string) =>
    `${base.slice(0, maxGroupName - suffix.length).trimEnd()}${suffix}`;
  let candidate = named(" copy");
  for (let index = 2; taken.has(candidate.toLocaleLowerCase()); index += 1)
    candidate = named(` copy ${index}`);
  return candidate;
}

/** Hides or shows every object; `hidden` undefined toggles: all shown unless all are. */
export function setObjectsHidden(
  scene: PlaygroundScene,
  ids: readonly string[],
  hidden?: boolean,
): PlaygroundScene {
  const chosen = new Set(ids);
  const targets = scene.objects.filter((object) => chosen.has(object.id));
  const next = hidden ?? !targets.every((object) => object.hidden === true);
  return {
    ...scene,
    objects: scene.objects.map((object) => {
      if (!chosen.has(object.id)) return object;
      if (next) return { ...object, hidden: true };
      const { hidden: _hidden, ...rest } = object;
      return rest;
    }),
  };
}

export function removeObjects(scene: PlaygroundScene, ids: readonly string[]): PlaygroundScene {
  const chosen = new Set(ids);
  return tidyGroups({
    ...scene,
    objects: scene.objects.filter((object) => !chosen.has(object.id)),
  });
}

/** The middle of the objects' origins: what a selection or group turns and scales about. */
export function selectionCenter(objects: readonly Pick<SceneObject, "position">[]): Vector {
  if (!objects.length) return [0, 0, 0];
  const min: Vector = [Infinity, Infinity, Infinity];
  const max: Vector = [-Infinity, -Infinity, -Infinity];
  for (const { position } of objects)
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis]!, position[axis]!);
      max[axis] = Math.max(max[axis]!, position[axis]!);
    }
  return [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
}

export type GroupTransform = {
  /** Added to every position. */
  move?: Vector;
  /** XYZ Euler radians, turned about the pivot. */
  rotate?: Vector;
  /** Multiplies scale and the distance from the pivot. */
  scale?: number;
};

/**
 * Moves, turns and scales objects together about `pivot`, as one rigid piece: the
 * spacing between them scales and turns with them.
 */
export function transformObjects<T extends Pick<SceneObject, "position" | "rotation" | "scale">>(
  objects: readonly T[],
  pivot: Vector,
  { move = [0, 0, 0], rotate = [0, 0, 0], scale = 1 }: GroupTransform,
): T[] {
  const center = new Vector3(...pivot);
  const turn = new Quaternion().setFromEuler(new Euler(...rotate));
  const shift = new Vector3(...move);
  const euler = new Euler();
  const turned = rotate.some((angle) => angle !== 0);
  return objects.map((object) => {
    const position = new Vector3(...object.position)
      .sub(center)
      .multiplyScalar(scale)
      .applyQuaternion(turn)
      .add(center)
      .add(shift);
    // Without a turn, rotations keep their exact values rather than a round trip.
    if (!turned)
      return { ...object, position: position.toArray() as Vector, scale: object.scale * scale };
    euler.setFromQuaternion(
      turn.clone().multiply(new Quaternion().setFromEuler(new Euler(...object.rotation))),
    );
    return {
      ...object,
      position: position.toArray() as Vector,
      rotation: [euler.x, euler.y, euler.z] as Vector,
      scale: object.scale * scale,
    };
  });
}

/**
 * The Objects list's click rules: a plain click selects, Ctrl toggles, Shift selects
 * the run between the last clicked and this one in list order. A group's row clicks
 * all its members at once.
 */
export function clickSelection(
  current: readonly string[],
  order: readonly string[],
  clicked: readonly string[],
  { toggle = false, range = false }: { toggle?: boolean; range?: boolean } = {},
): string[] {
  if (range && current.length) {
    const anchor = order.indexOf(current.at(-1)!);
    const target = order.indexOf(clicked.at(-1)!);
    if (anchor >= 0 && target >= 0) {
      const [from, to] = anchor < target ? [anchor, target] : [target, anchor];
      // The anchor stays last, so a second Shift-click runs from the same place.
      const anchorId = current.at(-1)!;
      return [...order.slice(from, to + 1).filter((id) => id !== anchorId), anchorId];
    }
  }
  if (toggle) {
    const all = clicked.every((id) => current.includes(id));
    return all
      ? current.filter((id) => !clicked.includes(id))
      : [...current.filter((id) => !clicked.includes(id)), ...clicked];
  }
  return [...clicked];
}

/**
 * The viewport's click rules. Clicking a grouped object picks its whole group, and
 * clicking it again once the group is picked picks that object alone. Ctrl or Shift
 * adds to the selection, or takes away what is already in it; clicking empty space
 * clears the selection unless one of them is held.
 */
export function pickObject(
  scene: PlaygroundScene,
  current: readonly string[],
  id: string | null,
  additive: boolean,
): string[] {
  if (id === null) return additive ? [...current] : [];
  const object = scene.objects.find((item) => item.id === id);
  if (!object) return [...current];
  const unit = object.groupId ? groupMembers(scene, object.groupId).map((item) => item.id) : [id];
  if (additive) return clickSelection(current, [], unit, { toggle: true });
  const groupPicked =
    unit.length > 1 &&
    current.length === unit.length &&
    unit.every((member) => current.includes(member));
  return groupPicked ? [id] : unit;
}

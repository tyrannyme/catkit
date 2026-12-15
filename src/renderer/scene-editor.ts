import { carryPieces } from "../shared/scene-fit.ts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Pack } from "@shared/pack.ts";
import { tidyGroups } from "../shared/scene-groups.ts";
import { readPack, replaceScene } from "./pack-read.ts";
import {
  createSceneHistory,
  describeStep,
  type ChangeSource,
  type Edit,
  type HistoryStatus,
} from "./scene-history.ts";

type History = ReturnType<typeof createSceneHistory>;
const idle: HistoryStatus = { undo: null, redo: null, busy: false };

/**
 * The open pack's scene histories, one per scene, so an agent's edit to a scene the user
 * isn't looking at is still a step when they open it. `pack` is the pack as last read
 * or saved; a change to a scene in it that the history didn't make is an outside edit.
 * `observe` checks a pack read for a known cause, such as an agent's tool, first.
 */
export function useSceneEditor(
  packId: string,
  sceneId: string | undefined,
  pack: Pack | null,
  onSaved: (pack: Pack) => void,
) {
  const saved = useRef(onSaved);
  saved.current = onSaved;
  const [statuses, setStatuses] = useState<Record<string, HistoryStatus>>({});
  const histories = useMemo(() => new Map<string, History>(), [packId]);
  const history = useCallback(
    (id: string) => {
      let found = histories.get(id);
      if (!found) {
        found = createSceneHistory(
          async () => {
            const scene = (await readPack(packId)).scenes.find((item) => item.id === id);
            if (!scene) throw new Error("This scene is no longer available.");
            return scene;
          },
          async (expected, scene) => {
            saved.current(await replaceScene(packId, expected, scene));
          },
          (status) => setStatuses((current) => ({ ...current, [id]: status })),
          describeStep,
        );
        histories.set(id, found);
      }
      return found;
    },
    [histories, packId],
  );
  const observe = useCallback(
    (read: Pack, source?: ChangeSource) => {
      if (read.id !== packId) return;
      for (const scene of read.scenes) void history(scene.id).observe(scene, source);
      for (const id of histories.keys())
        if (!read.scenes.some((scene) => scene.id === id)) histories.delete(id);
    },
    [history, histories, packId],
  );
  useEffect(() => {
    if (pack) observe(pack);
  }, [pack, observe]);

  const active = sceneId ? history(sceneId) : null;
  // The store drops empty groups on save; doing it here too keeps the undo history's
  // copy of the scene identical to the saved one.
  const edit = useCallback(
    (change: Edit, name?: string) => {
      if (!active) return Promise.reject(new Error("This scene is no longer available."));
      return active.edit((scene) => tidyGroups(carryPieces(scene, change(scene))), name);
    },
    [active],
  );
  const undo = useCallback(() => active?.undo() ?? Promise.resolve(null), [active]);
  const redo = useCallback(() => active?.redo() ?? Promise.resolve(null), [active]);
  return { edit, undo, redo, observe, status: (sceneId && statuses[sceneId]) || idle };
}

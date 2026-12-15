import { Vector3, Quaternion, type Camera, type Object3D, type Scene } from "three";
import { effectSetSchema, type SceneEffect } from "../shared/effects.ts";
import { playEffect } from "../shared/effect-player.ts";
import type { Pack } from "../shared/pack.ts";
import { viewportHost } from "./viewport-host.ts";
import { effectDrawing } from "./effect-drawing.ts";

export function viewportEffects(
  world: Scene,
  root: (id: string) => Object3D | undefined,
  invalidate: () => void,
) {
  let key = "",
    pending = false,
    started = -1;
  let players: {
    drawing: ReturnType<typeof effectDrawing>;
    row: SceneEffect;
    player: ReturnType<typeof playEffect>;
  }[] = [];
  let frame = -1;
  return {
    update(pack: Pack, rows: SceneEffect[] = []) {
      const sets = new Map(pack.effectSets?.map((s) => [s.name, s.version]));
      const next = JSON.stringify([pack.id, rows, rows.map((r) => sets.get(r.set))]);
      if (key === next) return;
      key = next;
      started = frame = -1;
      players.forEach((p) => p.drawing.dispose());
      players = [];
      pending = !!rows.length;
      if (!pending) return;
      const tables = new Map(
        [...new Set(rows.map((r) => r.set))].map((name) => [
          name,
          viewportHost()
            .readAssetBytes(pack.id, `effects/versions/${name}/${sets.get(name)}.fx.json`)
            .then((bytes) => effectSetSchema.parse(JSON.parse(new TextDecoder().decode(bytes)))),
        ]),
      );
      void Promise.all(
        rows.map(async (row) => ({
          row,
          player: playEffect((await tables.get(row.set))!, row.effect, {
            seed: row.seed ?? 0,
            size: row.size ?? 1000,
          }),
        })),
      )
        .then((result) => {
          if (next === key) players = result.map((p) => ({ ...p, drawing: effectDrawing(world) }));
        })
        .catch(console.error)
        .finally(() => {
          if (next === key) {
            pending = false;
            invalidate();
          }
        });
    },
    pending: () => pending,
    moving: () => players.some((p) => !p.player.finished),
    tick(time: number, camera: Camera) {
      if (!players.length) return;
      if (started < 0) started = time;
      const target = Math.max(frame, Math.floor((time - started) * 60));

      for (const { row, player, drawing } of players) {
        if (player.finished) continue;
        const spot = row.attach ? root(row.attach.to)?.getObjectByName(row.attach.spot) : null;
        if (row.attach && (!spot || !root(row.attach.to)?.visible)) {
          drawing.draw([], camera);
          continue;
        }
        const position = (
          spot?.getWorldPosition(new Vector3()) ?? new Vector3(...row.position!)
        ).multiplyScalar(1000);
        const rotation = spot?.getWorldQuaternion(new Quaternion()) ?? new Quaternion();
        const mount = {
          position,
          rotation,
          wind: new Vector3(...(row.wind ?? [0, 0, 0])),
          amount: row.amount ?? 1000,
          tint: row.tint ?? "FFFFFF",
        };
        for (let i = Math.max(frame + 1, target - 119); i <= target; i++) player.step(mount);
        drawing.draw(player.particles, camera);
      }
      frame = target;
    },
    dispose() {
      key = "";
      players.forEach((p) => p.drawing.dispose());
      players = [];
    },
  };
}

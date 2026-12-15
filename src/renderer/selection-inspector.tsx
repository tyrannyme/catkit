import type { ReactNode } from "react";
import { Eye, EyeOff, Group, Trash2, Ungroup } from "@/icons.tsx";
import { ScrubNumberField, XyzField } from "@/components/ui/number-field.tsx";
import type { PlaygroundScene, SceneObject } from "@shared/pack.ts";
import { selectionCenter } from "@shared/scene-groups.ts";
import { InspectorSection } from "./inspector-fields.tsx";
import { shortcuts } from "./shortcuts.ts";

type Vector = [number, number, number];

/** The value every object shares, or null when they differ. */
function shared(values: readonly number[]): number | null {
  const first = values[0];
  if (first === undefined) return null;
  return values.every((value) => Math.abs(value - first) < 1e-6) ? first : null;
}

const degrees = (radians: number) => (radians * 180) / Math.PI;

/**
 * Several selected objects: Position is their centre and moves them together;
 * rotation and scale show what they share, a dash where they differ, and an edit sets
 * that value on every one of them. The gizmo turns and scales them as one piece.
 */
export function SelectionInspector({
  scene,
  objects,
  onEdit,
  onToggleHidden,
  onGroup,
  onUngroup,
  onRemove,
  colors,
}: {
  scene: PlaygroundScene;
  objects: readonly SceneObject[];
  onEdit(change: (scene: PlaygroundScene) => PlaygroundScene): void;
  onToggleHidden(): void;
  onGroup(): void;
  onUngroup(): void;
  onRemove(): void;
  /** The colour slots the copies share, when they are all one model. */
  colors?: ReactNode;
}) {
  const ids = new Set(objects.map((object) => object.id));
  const group = scene.groups?.find(
    (item) =>
      objects.every((object) => object.groupId === item.id) &&
      scene.objects.filter((object) => object.groupId === item.id).length === objects.length,
  );
  const grouped = objects.some((object) => object.groupId !== undefined);
  const hidden = objects.every((object) => object.hidden === true);
  const center = selectionCenter(objects);
  const rotation = [0, 1, 2].map((axis) =>
    shared(objects.map((object) => degrees(object.rotation[axis]!))),
  ) as [number | null, number | null, number | null];
  const scale = shared(objects.map((object) => object.scale));
  const key = objects.map((object) => object.id).join(",");

  const update = (change: (object: SceneObject) => SceneObject) =>
    onEdit((current) => ({
      ...current,
      objects: current.objects.map((object) => (ids.has(object.id) ? change(object) : object)),
    }));
  const move = (axis: 0 | 1 | 2, value: number) =>
    onEdit((current) => {
      const offset = value - selectionCenter(current.objects.filter((o) => ids.has(o.id)))[axis];
      return {
        ...current,
        objects: current.objects.map((object) => {
          if (!ids.has(object.id)) return object;
          const position = [...object.position] as Vector;
          position[axis] += offset;
          return { ...object, position };
        }),
      };
    });

  return (
    <InspectorSection
      title={group?.name ?? `${objects.length} objects`}
      open
      actions={
        <>
          <button
            type="button"
            className="plain-icon"
            aria-label={hidden ? "Show selected objects" : "Hide selected objects"}
            title={hidden ? "Show" : "Hide"}
            onClick={onToggleHidden}
          >
            {hidden ? <EyeOff size={16} /> : <Eye size={16} />}
          </button>
          <button
            type="button"
            className="plain-icon"
            aria-label={grouped ? "Ungroup" : "Group"}
            title={grouped ? `Ungroup (${shortcuts.ungroup})` : `Group (${shortcuts.group})`}
            onClick={grouped ? onUngroup : onGroup}
          >
            {grouped ? <Ungroup size={16} /> : <Group size={16} />}
          </button>
          <button
            type="button"
            className="plain-icon"
            aria-label={`Remove ${objects.length} objects from the scene`}
            title="Remove from the scene"
            onClick={onRemove}
          >
            <Trash2 size={16} />
          </button>
        </>
      }
    >
      <div className="context-selection">
        <XyzField
          key={`${key}-center`}
          label="Centre"
          value={center}
          step={0.25}
          onCommitAxis={move}
        />
        <XyzField
          key={`${key}-rotation`}
          label="Rotation"
          unit="°"
          value={rotation}
          step={15}
          onCommitAxis={(axis, value) =>
            update((object) => {
              const next = [...object.rotation] as Vector;
              next[axis] = (value * Math.PI) / 180;
              return { ...object, rotation: next };
            })
          }
        />
        <div className="ck-xyz" role="group" aria-label="Scale">
          <span className="ck-field-label">Scale</span>
          <ScrubNumberField
            key={`${key}-scale`}
            className="context-scale"
            label="Scale"
            axis="⇲"
            value={scale}
            min={0.05}
            step={0.1}
            onCommit={(value) => update((object) => ({ ...object, scale: value }))}
          />
        </div>
        {colors}
      </div>
    </InspectorSection>
  );
}

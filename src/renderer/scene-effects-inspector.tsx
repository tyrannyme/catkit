import { glbSpots } from "../shared/glb-spots.ts";
import { selectedRevision, type SceneObject, type PackModel } from "../shared/pack.ts";
import { useEffect, useState } from "react";
import { Plus, Sparkles, Trash2 } from "@/icons.tsx";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { ScrubNumberField, XyzField } from "@/components/ui/number-field.tsx";
import { starterMount, starterTable } from "../shared/starter-effects.ts";
import { InspectorSection } from "./inspector-fields.tsx";
import type { Pack, PlaygroundScene } from "../shared/pack.ts";
import { effectSetSchema, largestEffect, type SceneEffect } from "../shared/effects.ts";

function MountNote({
  packId,
  selected,
  sets,
}: {
  packId: string;
  selected: string;
  sets: Pack["effectSets"];
}) {
  const [set, name] = selected.split("/");
  const version = sets?.find((s) => s.name === set)?.version;
  const [note, setNote] = useState<string>();
  useEffect(() => {
    if (!version || !name || !Object.hasOwn(starterTable.effects, name)) return;
    let active = true;
    void window.catkit
      .readAssetBytes(packId, `effects/versions/${set}/${version}.fx.json`)
      .then((bytes) => {
        if (active)
          setNote(
            starterMount(
              effectSetSchema.parse(JSON.parse(new TextDecoder().decode(bytes))),
              name,
              true,
            ),
          );
      })
      .catch(() => {
        if (active) setNote(undefined);
      });
    return () => {
      active = false;
    };
  }, [packId, set, name, version]);
  return note ? <p className="context-field-hint">{note}</p> : null;
}

export function SceneEffectsInspector({
  sets,
  packId,
  model,
  parent,
  scene,
  onChange,
}: {
  sets: Pack["effectSets"];
  packId: string;
  model: PackModel | undefined;
  parent: SceneObject | undefined;
  scene: PlaygroundScene;
  onChange: (rows: SceneEffect[]) => void;
}) {
  const [choice, choose] = useState<string | null>(null);
  const [mounts, setMounts] = useState<string[]>([]);
  const path = sets?.length && model ? selectedRevision(model)?.path : undefined;
  useEffect(() => {
    let active = true;
    setMounts([]);
    if (path)
      void window.catkit
        .readAssetBytes(packId, path)
        .then((bytes) => {
          if (active) setMounts(glbSpots(bytes).spots.map((s) => s.name));
        })
        .catch(() => {
          if (active) setMounts([]);
        });
    return () => {
      active = false;
    };
  }, [packId, path]);
  const [index, select] = useState(0);
  const rows = scene.effects ?? [];
  const names = sets?.flatMap((s) => s.effects.map((name) => s.name + "/" + name)) ?? [];
  if (!names.length) return null;
  const selected = choice && names.includes(choice) ? choice : names[0]!;
  const current = rows[index] ?? rows[0];
  const patch = (change: Partial<SceneEffect>) =>
    onChange(rows.map((r) => (r === current ? { ...r, ...change } : r)));
  return (
    <InspectorSection title="Pack effects" icon={<Sparkles size={15} />} hint={String(rows.length)}>
      <div className="particle-add">
        <Select value={selected} onValueChange={choose}>
          <SelectTrigger aria-label="Pack effect">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {names.map((name) => (
              <SelectItem value={name} key={name}>
                {name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <button
          type="button"
          className="library-icon-button"
          aria-label="Place effect at camera target"
          onClick={() => {
            const [set, effect] = selected.split("/");
            select(rows.length);
            onChange([
              ...rows,
              { set: set!, effect: effect!, position: scene.cameraTarget ?? [0, 0.7, 0] },
            ]);
          }}
        >
          <Plus size={14} />
        </button>
      </div>
      <MountNote key={selected} packId={packId} selected={selected} sets={sets} />
      {parent && mounts.length > 0 && (
        <Select
          value=""
          onValueChange={(spot) => {
            if (!spot) return;
            const [set, effect] = selected.split("/");
            select(rows.length);
            onChange([...rows, { set: set!, effect: effect!, attach: { to: parent.id, spot } }]);
          }}
        >
          <SelectTrigger aria-label="Attach effect to selected object">
            <SelectValue>Attach to a spot…</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {mounts.map((spot) => (
              <SelectItem key={spot} value={spot}>
                {spot}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {current && (
        <>
          <div className="particle-add">
            <Select value={String(rows.indexOf(current))} onValueChange={(v) => select(Number(v))}>
              <SelectTrigger aria-label="Placed effect">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {rows.map((row, i) => (
                  <SelectItem key={i} value={String(i)}>
                    {i + 1} · {row.effect}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <button
              type="button"
              className="library-icon-button"
              aria-label="Remove effect"
              onClick={() => onChange(rows.filter((r) => r !== current))}
            >
              <Trash2 size={14} />
            </button>
          </div>
          {current.position ? (
            <XyzField
              label="Position"
              step={0.25}
              value={current.position}
              onCommit={(position) => patch({ position })}
            />
          ) : (
            <p>Attached to {current.attach?.spot}</p>
          )}
          <div className="context-selection">
            {(["size", "amount"] as const).map((field) => {
              const label = field === "size" ? "Size" : "Amount";
              return (
                <div className="ck-xyz" key={field}>
                  <span className="ck-field-label">{label}</span>
                  <ScrubNumberField
                    className="context-scale"
                    label={label}
                    axis="⇲"
                    unit="%"
                    min={0}
                    max={field === "size" ? largestEffect / 10 : 100}
                    step={1}
                    value={(current[field] ?? 1000) / 10}
                    onCommit={(v) => patch({ [field]: Math.round(v * 10) })}
                  />
                </div>
              );
            })}
          </div>
          <button type="button" onClick={() => patch({ seed: ((current.seed ?? 0) + 1) % 65536 })}>
            Play again
          </button>
        </>
      )}
    </InspectorSection>
  );
}

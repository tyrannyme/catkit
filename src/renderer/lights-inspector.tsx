import { Lightbulb, Plus, Trash2 } from "@/icons.tsx";
import { useState } from "react";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { defaultSceneLight, sceneLightsSchema, type SceneLight } from "@shared/scene-lights.ts";
import {
  ColorField,
  InspectorMore,
  InspectorSection,
  NumberField,
  VectorField,
} from "./inspector-fields.tsx";

export function LightsInspector({
  value = [],
  onChange,
  onPreview,
}: {
  value?: SceneLight[] | undefined;
  onChange(value: SceneLight[]): void;
  /** The lights while a colour is being picked; null to drop the preview. */
  onPreview?(value: SceneLight[] | null): void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState("");
  const light = value.find((item) => item.id === selected) ?? value[0];
  const commit = (next: SceneLight[]) => {
    const parsed = sceneLightsSchema.safeParse(next);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Check light settings.");
      return;
    }
    setError("");
    onChange(parsed.data);
  };
  const patch = (change: Partial<SceneLight>) => {
    if (light)
      commit(
        value.map((item) => (item.id === light.id ? ({ ...item, ...change } as SceneLight) : item)),
      );
  };
  const add = (type: SceneLight["type"]) => {
    const next = defaultSceneLight(type, crypto.randomUUID());
    commit([...value, next]);
    setSelected(next.id);
  };
  return (
    <InspectorSection
      title="Local lights"
      icon={<Lightbulb size={15} />}
      hint={value.length ? `${value.length}` : "None"}
    >
      <div className="inspector-add" role="group" aria-label="Add a light">
        <button type="button" disabled={value.length >= 12} onClick={() => add("point")}>
          <Plus size={13} /> Warm lantern
        </button>
        <button type="button" disabled={value.length >= 12} onClick={() => add("spot")}>
          <Plus size={13} /> Spotlight
        </button>
      </div>
      {light && (
        <>
          <div className="particle-add">
            <Select
              value={light.id}
              onValueChange={(value) => {
                setSelected(value);
                setError("");
              }}
            >
              <SelectTrigger aria-label="Local light">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {value.map((item, index) => (
                  <SelectItem key={item.id} value={item.id}>
                    {index + 1} · {item.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <button
              type="button"
              className="library-icon-button"
              aria-label="Remove local light"
              onClick={() => commit(value.filter((item) => item.id !== light.id))}
            >
              <Trash2 size={14} />
            </button>
          </div>
          <label className="inspector-number">
            <span>Light name</span>
            <input
              key={`${light.id}:${light.name}`}
              aria-label="Light name"
              defaultValue={light.name}
              maxLength={80}
              onBlur={(event) => {
                const name = event.target.value.trim();
                if (name) patch({ name });
                else event.target.value = light.name;
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
            />
          </label>
          <label className="inspector-check">
            <input
              type="checkbox"
              checked={light.enabled !== false}
              onChange={(event) => patch({ enabled: event.target.checked })}
            />
            Enabled
          </label>
          <VectorField
            label="Light position"
            axes={["X", "Y", "Z"]}
            value={light.position}
            min={-100}
            max={100}
            onChange={(position) => patch({ position: position as [number, number, number] })}
          />
          <div className="inspector-fields">
            <ColorField
              label="Light color"
              value={light.color}
              onChange={(color) => patch({ color })}
              onPreview={(color) =>
                onPreview?.(
                  color === null
                    ? null
                    : value.map((item) => (item.id === light.id ? { ...item, color } : item)),
                )
              }
            />
            <NumberField
              label="Light strength"
              value={light.intensity}
              min={0}
              max={500}
              step={1}
              onChange={(intensity) => patch({ intensity })}
            />
          </div>
          {light.type === "spot" && (
            <>
              <VectorField
                label="Aim at"
                axes={["X", "Y", "Z"]}
                value={light.target}
                min={-100}
                max={100}
                onChange={(target) => patch({ target: target as [number, number, number] })}
              />
              <div className="inspector-fields">
                <NumberField
                  label="Cone angle °"
                  value={(light.angle * 180) / Math.PI}
                  min={3}
                  max={90}
                  step={1}
                  onChange={(angle) => patch({ angle: (angle * Math.PI) / 180 })}
                />
                <NumberField
                  label="Soft edge"
                  value={light.penumbra}
                  min={0}
                  max={1}
                  onChange={(penumbra) => patch({ penumbra })}
                />
              </div>
            </>
          )}
          <InspectorMore id="light-falloff" title="Falloff and shadows">
            <div className="inspector-fields">
              <NumberField
                label="Light reach"
                value={light.distance}
                min={0.25}
                max={100}
                step={0.25}
                onChange={(distance) => patch({ distance })}
              />
              <NumberField
                label="Light falloff"
                value={light.decay}
                min={1}
                max={2}
                onChange={(decay) => patch({ decay })}
              />
            </div>
            <label className="inspector-check">
              <input
                type="checkbox"
                checked={light.castShadow}
                onChange={(event) => patch({ castShadow: event.target.checked })}
              />
              Cast local shadows
            </label>
          </InspectorMore>
        </>
      )}
      {error && (
        <p className="inspector-hint" role="alert">
          {error}
        </p>
      )}
      <p className="inspector-hint">
        For a lantern, place the light just outside the glass. Reduce the ambient light to see which
        objects the lantern lights up.
      </p>
    </InspectorSection>
  );
}

import { Plus, Sparkles, Trash2 } from "@/icons.tsx";
import { useState } from "react";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import {
  defaultParticleEmitter,
  particlePresets,
  type SceneParticleEmitter,
} from "@shared/scene-particles.ts";
import {
  ColorField,
  InspectorMore,
  InspectorSection,
  NumberField,
  VectorField,
} from "./inspector-fields.tsx";

export function ParticlesInspector({
  value = [],
  onChange,
  onPreview,
}: {
  value?: SceneParticleEmitter[] | undefined;
  onChange(value: SceneParticleEmitter[]): void;
  /** The emitters while a colour is being picked; null to drop the preview. */
  onPreview?(value: SceneParticleEmitter[] | null): void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const emitter = value.find((item) => item.id === selected) ?? value[0];
  const total = value.reduce((sum, item) => sum + item.count, 0);
  const patch = (change: Partial<SceneParticleEmitter>) => {
    if (emitter)
      onChange(value.map((item) => (item.id === emitter.id ? { ...item, ...change } : item)));
  };
  const add = (preset: SceneParticleEmitter["preset"]) => {
    const next = defaultParticleEmitter(preset, crypto.randomUUID());
    next.count = Math.min(next.count, 4000 - total);
    onChange([...value, next]);
    setSelected(next.id);
  };
  return (
    <InspectorSection
      title="Particles"
      icon={<Sparkles size={15} />}
      hint={value.length ? `${total}` : "None"}
    >
      <div className="inspector-add" role="group" aria-label="Add particles">
        {particlePresets.map((name) => (
          <button
            key={name}
            type="button"
            disabled={value.length >= 8 || total >= 4000}
            onClick={() => add(name)}
          >
            <Plus size={13} /> {name[0]!.toUpperCase() + name.slice(1)}
          </button>
        ))}
      </div>
      {emitter && (
        <>
          <div className="particle-add">
            <Select value={emitter.id} onValueChange={(value) => setSelected(value)}>
              <SelectTrigger aria-label="Particle emitter">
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
              aria-label="Remove particle emitter"
              onClick={() => onChange(value.filter((item) => item.id !== emitter.id))}
            >
              <Trash2 size={14} />
            </button>
          </div>
          <div className="inspector-fields">
            <NumberField
              label="Particle count"
              value={emitter.count}
              min={1}
              max={Math.min(1000, 4000 - total + emitter.count)}
              step={10}
              onChange={(count) => patch({ count: Math.round(count) })}
            />
            <NumberField
              label="Particle size"
              value={emitter.size}
              min={0.01}
              max={0.5}
              step={0.01}
              onChange={(size) => patch({ size })}
            />
            <NumberField
              label="Particle speed"
              value={emitter.speed}
              min={0}
              max={3}
              onChange={(speed) => patch({ speed })}
            />
            <ColorField
              label="Particle color"
              value={emitter.color}
              onChange={(color) => patch({ color })}
              onPreview={(color) =>
                onPreview?.(
                  color === null
                    ? null
                    : value.map((item) => (item.id === emitter.id ? { ...item, color } : item)),
                )
              }
            />
          </div>
          <InspectorMore id="particle-area" title="Emitter area">
            <VectorField
              label="Emitter centre"
              axes={["X", "Y", "Z"]}
              value={emitter.center}
              min={-100}
              max={100}
              onChange={(center) => patch({ center: center as [number, number, number] })}
            />
            <VectorField
              label="Emitter size"
              axes={["W", "H", "D"]}
              value={emitter.bounds}
              min={0.1}
              max={50}
              onChange={(bounds) => patch({ bounds: bounds as [number, number, number] })}
            />
            <div className="inspector-fields">
              <NumberField
                label="Particle seed"
                value={emitter.seed}
                min={0}
                max={9999}
                step={1}
                onChange={(seed) => patch({ seed: Math.round(seed) })}
              />
            </div>
          </InspectorMore>
          <p className="inspector-hint">
            Keep the focal asset clear. Small, localized emitters usually read better than a screen
            full of particles.
          </p>
        </>
      )}
    </InspectorSection>
  );
}

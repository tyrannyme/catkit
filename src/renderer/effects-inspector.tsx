import { Aperture } from "@/icons.tsx";
import type { ScenePostprocessing } from "@shared/scene-postprocessing.ts";
import { resolvePostprocessing } from "@shared/scene-postprocessing.ts";
import {
  InspectorGroup,
  InspectorMore,
  InspectorSection,
  NumberField,
  SliderField,
} from "./inspector-fields.tsx";

type Field = {
  key: Exclude<keyof ScenePostprocessing, "enabled" | "depthOfField">;
  label: string;
  min: number;
  max: number;
  step?: number;
};
const groups: Array<{ title: string; fields: Field[] }> = [
  {
    title: "Contact shadows",
    fields: [
      { key: "ambientOcclusion", label: "Strength", min: 0, max: 2 },
      { key: "aoRadius", label: "Radius", min: 0.01, max: 2, step: 0.05 },
    ],
  },
  {
    title: "Bloom",
    fields: [
      { key: "bloomStrength", label: "Strength", min: 0, max: 2 },
      { key: "bloomThreshold", label: "Threshold", min: 0, max: 3 },
      { key: "bloomRadius", label: "Spread", min: 0, max: 1 },
    ],
  },
  {
    title: "Color",
    fields: [
      { key: "vignette", label: "Vignette", min: 0, max: 1, step: 0.05 },
      { key: "saturation", label: "Saturation", min: 0, max: 2, step: 0.05 },
      { key: "contrast", label: "Contrast", min: 0.5, max: 1.5, step: 0.05 },
    ],
  },
];
const presets: Array<{ name: string; settings: ScenePostprocessing }> = [
  {
    name: "Clean",
    settings: {
      enabled: true,
      ambientOcclusion: 0.7,
      aoRadius: 0.2,
      bloomStrength: 0,
      vignette: 0,
      saturation: 1,
      contrast: 1,
    },
  },
  {
    name: "Cinematic",
    settings: {
      enabled: true,
      ambientOcclusion: 0.85,
      aoRadius: 0.25,
      bloomStrength: 0.2,
      bloomThreshold: 1,
      bloomRadius: 0.4,
      vignette: 0.18,
      saturation: 1.08,
      contrast: 1.07,
    },
  },
  {
    name: "Dreamy",
    settings: {
      enabled: true,
      ambientOcclusion: 0.4,
      aoRadius: 0.2,
      bloomStrength: 0.5,
      bloomThreshold: 0.8,
      bloomRadius: 0.65,
      vignette: 0.1,
      saturation: 0.9,
      contrast: 0.95,
    },
  },
];
export function EffectsInspector({
  value,
  onChange,
  onPreview,
}: {
  value: ScenePostprocessing | undefined;
  onChange(value: ScenePostprocessing): void;
  onPreview(value: ScenePostprocessing | null): void;
}) {
  const settings = resolvePostprocessing(value);
  const patch = (next: ScenePostprocessing) => onChange({ ...value, ...next });
  const finishPreset = (next: ScenePostprocessing) =>
    onChange({
      ...next,
      depthOfField: settings.depthOfField,
      focusDistance: settings.focusDistance,
      aperture: settings.aperture,
      maxBlur: settings.maxBlur,
    });
  const activePreset = settings.enabled
    ? presets.find((preset) =>
        Object.entries(preset.settings).every(
          ([key, setting]) => value?.[key as keyof ScenePostprocessing] === setting,
        ),
      )
    : undefined;
  return (
    <InspectorSection
      title="Postprocessing"
      icon={<Aperture size={15} />}
      hint={settings.enabled ? (activePreset?.name ?? "On") : "Off"}
    >
      <label className="inspector-check">
        <input
          type="checkbox"
          checked={settings.enabled}
          onChange={(event) => patch({ enabled: event.target.checked })}
        />
        Finish the render
      </label>
      <div className="environment-moods effects-presets" role="group" aria-label="Finish presets">
        {presets.map((preset) => (
          <button
            key={preset.name}
            type="button"
            aria-pressed={preset === activePreset}
            onClick={() => finishPreset(preset.settings)}
          >
            {preset.name}
          </button>
        ))}
      </div>
      {settings.enabled && (
        <>
          <label className="inspector-check">
            <input
              type="checkbox"
              checked={settings.depthOfField}
              onChange={(event) => patch({ depthOfField: event.target.checked })}
            />
            Depth of field
          </label>
          {settings.depthOfField && (
            <div className="inspector-fields">
              <NumberField
                label="Focus distance"
                value={settings.focusDistance}
                min={0.1}
                max={200}
                step={0.1}
                onChange={(focusDistance) => patch({ focusDistance })}
              />
              <SliderField
                label="Lens opening"
                value={settings.aperture}
                min={0}
                max={1}
                step={0.05}
                onChange={(aperture) => patch({ aperture })}
                onPreview={(aperture) => onPreview(aperture === null ? null : { aperture })}
              />
              <SliderField
                label="Bokeh radius"
                value={settings.maxBlur}
                min={0}
                max={40}
                step={1}
                onChange={(maxBlur) => patch({ maxBlur })}
                onPreview={(maxBlur) => onPreview(maxBlur === null ? null : { maxBlur })}
              />
            </div>
          )}
          <InspectorMore id="postprocessing-fine-tune" title="Fine-tune">
            {groups.map((group) => (
              <InspectorGroup key={group.title} title={group.title}>
                <div className="inspector-fields">
                  {group.fields.map((field) => (
                    <SliderField
                      key={field.key}
                      label={field.label}
                      value={settings[field.key]}
                      min={field.min}
                      max={field.max}
                      step={field.step ?? 0.05}
                      onChange={(number) => patch({ [field.key]: number })}
                      onPreview={(number) =>
                        onPreview(number === null ? null : { [field.key]: number })
                      }
                    />
                  ))}
                </div>
              </InspectorGroup>
            ))}
          </InspectorMore>
        </>
      )}
    </InspectorSection>
  );
}

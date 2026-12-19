import { SceneEffectsInspector } from "./scene-effects-inspector.tsx";
import { LightsInspector } from "./lights-inspector.tsx";
import { EffectsInspector } from "./effects-inspector.tsx";
import { ParticlesInspector } from "./particles-inspector.tsx";
import { CloudSun, Mountain, Sun, Waves } from "@/icons.tsx";
import type { PlaygroundScene } from "@shared/pack.ts";
import {
  resolveEnvironment,
  type SceneSettingsPatch,
  type SceneEnvironment,
  type SceneTerrain,
  type SceneWater,
} from "@shared/scene-environment.ts";
import {
  ColorField,
  InspectorGroup,
  InspectorMore,
  InspectorSection,
  NumberField,
  SegmentedField,
  SliderField,
  VectorField,
} from "./inspector-fields.tsx";
import { SunDial } from "./sun-dial.tsx";
import { HdriInspector } from "./hdri-inspector.tsx";
import type { PackHdri } from "@shared/pack.ts";
import "./world-inspector.css";

const terrainDefault: SceneTerrain = {
  shape: "disc",
  width: 10,
  depth: 8,
  thickness: 0.35,
  center: [0, 0],
  topColor: "#94a776",
  sideColor: "#87734f",
};
const waterDefault: SceneWater = {
  shape: "disc",
  width: 14,
  depth: 12,
  center: [0, 0],
  level: -0.12,
  color: "#58aab1",
  opacity: 0.75,
};
const moods: Array<{ name: string; environment: SceneEnvironment }> = [
  {
    name: "Studio",
    environment: {
      sunAzimuth: -34,
      sunElevation: 51,
      sunIntensity: 2,
      ambientIntensity: 1.3,
      exposure: 1,
      sunColor: "#ffffff",
      ambientSkyColor: "#ffffff",
      ambientGroundColor: "#c3c4c7",
      fogDensity: 0,
      skyTopColor: "#f2efe6",
      skyHorizonColor: "#f2efe6",
      shadowSoftness: 1,
      clouds: 0,
      stars: 0,
    },
  },
  {
    name: "Morning",
    environment: {
      sunAzimuth: -45,
      sunElevation: 26,
      sunIntensity: 2,
      ambientIntensity: 1.2,
      exposure: 1,
      sunColor: "#edf5ff",
      ambientSkyColor: "#c0daf1",
      ambientGroundColor: "#849f94",
      skyTopColor: "#82b9dd",
      skyHorizonColor: "#d7e8ee",
      fogColor: "#c7dfe8",
      fogDensity: 0.015,
      shadowSoftness: 1.5,
      clouds: 0.4,
      stars: 0,
    },
  },
  {
    name: "Golden",
    environment: {
      sunAzimuth: -55,
      sunElevation: 24,
      sunIntensity: 2.4,
      ambientIntensity: 1.1,
      exposure: 1.1,
      sunColor: "#ffd5a0",
      ambientSkyColor: "#b8cde7",
      ambientGroundColor: "#b19b78",
      skyTopColor: "#91bbd1",
      skyHorizonColor: "#f5dab2",
      fogColor: "#eed5b5",
      fogDensity: 0.013,
      shadowSoftness: 3,
      clouds: 0.45,
      stars: 0,
    },
  },
  {
    name: "Sunset",
    environment: {
      sunAzimuth: -60,
      sunElevation: 7,
      sunIntensity: 2.2,
      ambientIntensity: 1,
      exposure: 1.05,
      sunColor: "#ffb07a",
      ambientSkyColor: "#a9b4d6",
      ambientGroundColor: "#8f716a",
      skyTopColor: "#2e4a6b",
      skyHorizonColor: "#f2a27c",
      fogColor: "#e0a487",
      fogDensity: 0.01,
      shadowSoftness: 2.5,
      clouds: 0.6,
      stars: 0,
    },
  },
  {
    name: "Mist",
    environment: {
      sunAzimuth: 35,
      sunElevation: 38,
      sunIntensity: 1.2,
      ambientIntensity: 1.5,
      exposure: 1,
      sunColor: "#f0efda",
      ambientSkyColor: "#d4e8e6",
      ambientGroundColor: "#8aa494",
      skyTopColor: "#a6c6cb",
      skyHorizonColor: "#e1e7db",
      fogColor: "#d4e2d9",
      fogDensity: 0.045,
      shadowSoftness: 4,
      clouds: 0,
      stars: 0,
    },
  },
  {
    name: "Moonlight",
    environment: {
      sunAzimuth: 120,
      sunElevation: 38,
      sunIntensity: 1.4,
      ambientIntensity: 0.55,
      exposure: 0.9,
      sunColor: "#b9d4ff",
      ambientSkyColor: "#849cc6",
      ambientGroundColor: "#45506b",
      skyTopColor: "#172943",
      skyHorizonColor: "#647c98",
      fogColor: "#526d88",
      fogDensity: 0.025,
      shadowSoftness: 3,
      clouds: 0.3,
      stars: 0.8,
    },
  },
];

const degrees = (radians: number) => (radians * 180) / Math.PI;

function MoodSwatch({ environment }: { environment: SceneEnvironment }) {
  const azimuth = ((environment.sunAzimuth ?? 0) * Math.PI) / 180;
  const elevation = environment.sunElevation ?? 45;
  return (
    <span
      className="mood-swatch"
      aria-hidden="true"
      style={{
        background: `linear-gradient(${environment.skyTopColor}, ${environment.skyHorizonColor})`,
      }}
    >
      <span
        className="mood-sun"
        style={{
          left: `${50 + Math.sin(azimuth) * 32}%`,
          top: `${78 - (elevation / 90) * 62}%`,
          background: environment.sunColor,
        }}
      />
    </span>
  );
}

/**
 * The scene's environment, split across two inspector tabs: Lighting (moods, sun,
 * fill, local lights, postprocessing) and World (sky, terrain, water, particles).
 */
export function WorldInspector({
  part,
  packId,
  hdris = [],
  effectSets,
  effectModel,
  effectParent,
  scene,
  scenes = [],
  onChange,
  onPreview,
  onImportHdri,
  onRemoveHdri,
}: {
  part: "lighting" | "world";
  packId: string;
  effectModel?: import("../shared/pack.ts").PackModel | undefined;
  effectParent?: import("../shared/pack.ts").SceneObject | undefined;
  effectSets?: import("../shared/pack.ts").Pack["effectSets"];
  hdris?: readonly PackHdri[] | undefined;
  scene: PlaygroundScene;
  /** Every scene in the pack. */
  scenes?: readonly PlaygroundScene[] | undefined;
  onChange(patch: SceneSettingsPatch): void;
  onPreview(patch: SceneSettingsPatch | null): void;
  onImportHdri(file: File): void;
  onRemoveHdri(path: string): Promise<void>;
}) {
  const env = scene.environment ?? {};
  const resolved = resolveEnvironment(scene);
  const environment = (patch: SceneEnvironment) => onChange({ environment: patch });
  const previewEnvironment =
    <K extends keyof SceneEnvironment>(key: K) =>
    (value: SceneEnvironment[K] | null) =>
      onPreview(value === null ? null : { environment: { [key]: value } });
  const terrain = (patch: Partial<SceneTerrain>) =>
    onChange({ terrain: { ...(scene.terrain ?? terrainDefault), ...patch } });
  const water = (patch: Partial<SceneWater>) =>
    onChange({ water: { ...(scene.water ?? waterDefault), ...patch } });
  const activeMood = moods.find((mood) =>
    Object.entries(mood.environment).every(
      // Scenes saved before a setting existed match a mood that turns it off.
      ([key, value]) => (env[key as keyof SceneEnvironment] ?? 0) === value,
    ),
  );
  const [sunX, sunY, sunZ] = resolved.sunPosition;
  return (
    <div className="world-inspector">
      {part === "lighting" && (
        <>
          <InspectorSection
            title="Lighting"
            icon={<Sun size={15} />}
            hint={activeMood?.name ?? (scene.environment ? "Custom" : undefined)}
            open
          >
            <div className="environment-moods" role="group" aria-label="Lighting moods">
              {moods.map((mood) => (
                <button
                  key={mood.name}
                  type="button"
                  aria-pressed={mood === activeMood}
                  onClick={() => environment(mood.environment)}
                >
                  <MoodSwatch environment={mood.environment} />
                  {mood.name}
                </button>
              ))}
            </div>
            <InspectorGroup title="Sun">
              <div className="sun-controls">
                <SunDial
                  value={{
                    sunAzimuth: degrees(Math.atan2(sunX, sunZ)),
                    sunElevation: degrees(Math.atan2(sunY, Math.hypot(sunX, sunZ))),
                  }}
                  sunColor={resolved.sunColor}
                  skyTop={resolved.skyTop}
                  skyHorizon={resolved.skyHorizon}
                  onPreview={(angles) => onPreview(angles && { environment: angles })}
                  onChange={environment}
                />
                <div className="sun-sliders">
                  <SliderField
                    label="Sun strength"
                    value={resolved.sunIntensity}
                    min={0}
                    max={8}
                    onChange={(sunIntensity) => environment({ sunIntensity })}
                    onPreview={previewEnvironment("sunIntensity")}
                  />
                  <SliderField
                    label="Shadow softness"
                    value={env.shadowSoftness ?? 1}
                    min={0}
                    max={4}
                    onChange={(shadowSoftness) => environment({ shadowSoftness })}
                    onPreview={previewEnvironment("shadowSoftness")}
                  />
                  <ColorField
                    label="Sun tint"
                    value={env.sunColor ?? resolved.sun}
                    onChange={(sunColor) => environment({ sunColor })}
                    onPreview={previewEnvironment("sunColor")}
                  />
                </div>
              </div>
            </InspectorGroup>
            <InspectorGroup title="Fill">
              <div className="inspector-fields">
                {!env.hdri && (
                  <SliderField
                    label="Ambient light"
                    value={resolved.ambientIntensity}
                    min={0}
                    max={4}
                    onChange={(ambientIntensity) => environment({ ambientIntensity })}
                    onPreview={previewEnvironment("ambientIntensity")}
                  />
                )}
                <SliderField
                  label="Exposure"
                  value={resolved.exposure}
                  min={0.25}
                  max={3}
                  step={0.05}
                  onChange={(exposure) => environment({ exposure })}
                  onPreview={previewEnvironment("exposure")}
                />
              </div>
              {env.hdri ? (
                <p className="inspector-hint">The HDRI lights the fill; set its strength below.</p>
              ) : (
                <ColorField
                  label="Ambient tint"
                  value={env.ambientSkyColor ?? resolved.sky}
                  onChange={(ambientSkyColor) => environment({ ambientSkyColor })}
                  onPreview={previewEnvironment("ambientSkyColor")}
                />
              )}
            </InspectorGroup>
          </InspectorSection>
          <HdriInspector
            packId={packId}
            hdris={hdris}
            scene={scene}
            scenes={scenes}
            onChange={onChange}
            onPreview={onPreview}
            onImport={onImportHdri}
            onRemove={onRemoveHdri}
          />
          <LightsInspector
            value={scene.lights}
            onChange={(lights) => onChange({ lights })}
            onPreview={(lights) => onPreview(lights && { lights })}
          />
        </>
      )}
      {part === "world" && (
        <>
          <InspectorSection
            title="Sky & atmosphere"
            icon={<CloudSun size={15} />}
            hint={env.fogDensity ? "Fog" : undefined}
          >
            <div
              className="sky-preview"
              aria-hidden="true"
              style={{
                background: `linear-gradient(${env.skyTopColor ?? resolved.background}, ${env.skyHorizonColor ?? resolved.background} 72%, ${resolved.ground} 72%)`,
              }}
            />
            <div className="inspector-fields">
              <ColorField
                label="Sky zenith"
                value={env.skyTopColor ?? resolved.background}
                onChange={(skyTopColor) => environment({ skyTopColor })}
                onPreview={previewEnvironment("skyTopColor")}
              />
              <ColorField
                label="Horizon"
                value={env.skyHorizonColor ?? resolved.background}
                onChange={(skyHorizonColor) => environment({ skyHorizonColor })}
                onPreview={previewEnvironment("skyHorizonColor")}
              />
              <ColorField
                label="Ground"
                value={resolved.ground}
                onChange={(groundColor) => environment({ groundColor })}
                onPreview={previewEnvironment("groundColor")}
              />
              <ColorField
                label="Fog tint"
                value={env.fogColor ?? resolved.background}
                onChange={(fogColor) => environment({ fogColor })}
                onPreview={previewEnvironment("fogColor")}
              />
            </div>
            <SliderField
              label="Clouds"
              value={resolved.clouds}
              min={0}
              max={1}
              step={0.05}
              onChange={(clouds) => environment({ clouds })}
              onPreview={previewEnvironment("clouds")}
            />
            {resolved.clouds > 0 && (
              <NumberField
                label="Cloud seed"
                value={resolved.cloudSeed}
                min={0}
                max={9999}
                step={1}
                onChange={(cloudSeed) => environment({ cloudSeed })}
              />
            )}
            <SliderField
              label="Stars"
              value={resolved.stars}
              min={0}
              max={1}
              step={0.05}
              onChange={(stars) => environment({ stars })}
              onPreview={previewEnvironment("stars")}
            />
            <SliderField
              label="Fog density"
              value={env.fogDensity ?? 0}
              min={0}
              max={0.12}
              step={0.005}
              onChange={(fogDensity) => environment({ fogDensity })}
              onPreview={previewEnvironment("fogDensity")}
            />
            <label className="inspector-check">
              <input
                type="checkbox"
                checked={scene.ground !== "none"}
                onChange={(event) => onChange({ ground: event.target.checked ? "plain" : "none" })}
              />
              Show ground
            </label>
            <label className="inspector-check">
              <input
                type="checkbox"
                disabled={scene.ground === "none"}
                checked={scene.ground === "grid"}
                onChange={(event) => onChange({ ground: event.target.checked ? "grid" : "plain" })}
              />
              Show ground grid
            </label>
          </InspectorSection>
          <InspectorSection
            title="Terrain"
            icon={<Mountain size={15} />}
            hint={scene.terrain ? (scene.terrain.hillHeight ? "Hills" : "Flat") : "None"}
          >
            <label className="inspector-check">
              <input
                type="checkbox"
                checked={!!scene.terrain}
                onChange={(event) =>
                  onChange({ terrain: event.target.checked ? { ...terrainDefault } : null })
                }
              />
              Terrain base
            </label>
            {scene.terrain && (
              <>
                <SegmentedField
                  label="Terrain shape"
                  value={scene.terrain.shape}
                  options={[
                    ["disc", "Island"],
                    ["rectangle", "Rectangle"],
                  ]}
                  onChange={(shape) => terrain({ shape })}
                />
                <div className="inspector-fields">
                  <NumberField
                    label="Terrain width"
                    value={scene.terrain.width}
                    min={0.25}
                    max={50}
                    onChange={(width) => terrain({ width })}
                  />
                  <NumberField
                    label="Terrain depth"
                    value={scene.terrain.depth}
                    min={0.25}
                    max={50}
                    onChange={(depth) => terrain({ depth })}
                  />
                  <ColorField
                    label="Surface"
                    value={scene.terrain.topColor}
                    onChange={(topColor) => terrain({ topColor })}
                    onPreview={(topColor) =>
                      onPreview(
                        topColor === null ? null : { terrain: { ...scene.terrain!, topColor } },
                      )
                    }
                  />
                  <ColorField
                    label="Earth"
                    value={scene.terrain.sideColor}
                    onChange={(sideColor) => terrain({ sideColor })}
                    onPreview={(sideColor) =>
                      onPreview(
                        sideColor === null ? null : { terrain: { ...scene.terrain!, sideColor } },
                      )
                    }
                  />
                </div>
                <SliderField
                  label="Hill height"
                  value={scene.terrain.hillHeight ?? 0}
                  min={0}
                  max={3}
                  step={0.05}
                  onChange={(hillHeight) => terrain({ hillHeight })}
                  onPreview={(hillHeight) =>
                    onPreview(
                      hillHeight === null ? null : { terrain: { ...scene.terrain!, hillHeight } },
                    )
                  }
                />
                {!!scene.terrain.hillHeight && (
                  <div className="inspector-fields">
                    <NumberField
                      label="Hill scale"
                      value={scene.terrain.hillScale ?? 4}
                      min={0.5}
                      max={20}
                      onChange={(hillScale) => terrain({ hillScale })}
                    />
                    <NumberField
                      label="Terrain seed"
                      value={scene.terrain.hillSeed ?? 1}
                      min={0}
                      max={9999}
                      step={1}
                      onChange={(hillSeed) => terrain({ hillSeed })}
                    />
                  </div>
                )}
                <InspectorMore id="terrain-placement" title="Position and base">
                  <VectorField
                    label="Terrain centre"
                    axes={["X", "Z"]}
                    value={scene.terrain.center}
                    min={-100}
                    max={100}
                    onChange={(center) => terrain({ center: center as [number, number] })}
                  />
                  <div className="inspector-fields">
                    <NumberField
                      label="Base thickness"
                      value={scene.terrain.thickness}
                      min={0.05}
                      max={5}
                      onChange={(thickness) => terrain({ thickness })}
                    />
                  </div>
                </InspectorMore>
                <p className="inspector-hint">
                  Existing objects keep their positions. Use Place on terrain for selected objects
                  after shaping hills.
                </p>
              </>
            )}
          </InspectorSection>
          <InspectorSection
            title="Water"
            icon={<Waves size={15} />}
            hint={scene.water ? "On" : "Off"}
          >
            <label className="inspector-check">
              <input
                type="checkbox"
                checked={!!scene.water}
                onChange={(event) =>
                  onChange({ water: event.target.checked ? { ...waterDefault } : null })
                }
              />
              Water surface
            </label>
            {scene.water && (
              <>
                <SegmentedField
                  label="Water shape"
                  value={scene.water.shape}
                  options={[
                    ["disc", "Lake"],
                    ["rectangle", "Rectangle"],
                  ]}
                  onChange={(shape) => water({ shape })}
                />
                <div className="inspector-fields">
                  <NumberField
                    label="Water width"
                    value={scene.water.width}
                    min={0.25}
                    max={50}
                    onChange={(width) => water({ width })}
                  />
                  <NumberField
                    label="Water depth"
                    value={scene.water.depth}
                    min={0.25}
                    max={50}
                    onChange={(depth) => water({ depth })}
                  />
                  <NumberField
                    label="Water level"
                    value={scene.water.level}
                    min={-2}
                    max={3}
                    onChange={(level) => water({ level })}
                  />
                  <ColorField
                    label="Water color"
                    value={scene.water.color}
                    onChange={(color) => water({ color })}
                    onPreview={(color) =>
                      onPreview(color === null ? null : { water: { ...scene.water!, color } })
                    }
                  />
                </div>
                <SliderField
                  label="Water opacity"
                  value={scene.water.opacity}
                  min={0.2}
                  max={1}
                  step={0.05}
                  onChange={(opacity) => water({ opacity })}
                  onPreview={(opacity) =>
                    onPreview(opacity === null ? null : { water: { ...scene.water!, opacity } })
                  }
                />
                <InspectorMore id="water-placement" title="Position">
                  <VectorField
                    label="Water centre"
                    axes={["X", "Z"]}
                    value={scene.water.center}
                    min={-100}
                    max={100}
                    onChange={(center) => water({ center: center as [number, number] })}
                  />
                </InspectorMore>
              </>
            )}
          </InspectorSection>
        </>
      )}
      {part === "lighting" && (
        <EffectsInspector
          value={scene.postprocessing}
          onChange={(postprocessing) => onChange({ postprocessing })}
          onPreview={(postprocessing) => onPreview(postprocessing && { postprocessing })}
        />
      )}
      {part === "world" && (
        <>
          <SceneEffectsInspector
            packId={packId}
            model={effectModel}
            parent={effectParent}
            scene={scene}
            sets={effectSets}
            onChange={(effects) => onChange({ effects })}
          />
          <ParticlesInspector
            value={scene.particles}
            onChange={(particles) => onChange({ particles })}
            onPreview={(particles) => onPreview(particles && { particles })}
          />
        </>
      )}
    </div>
  );
}

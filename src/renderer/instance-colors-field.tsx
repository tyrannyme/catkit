import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { RotateCcw } from "@/icons.tsx";
import {
  hexToHsv,
  hsvToHex,
  isPaletteEntry,
  palettesFor,
  pickedColor,
  recolorObjects,
  sharedOverride,
  type ColorSlot,
  type Hsv,
  type InstanceColor,
  type InstanceColorEdit,
} from "@shared/instance-colors.ts";
import {
  selectedRevision,
  type Pack,
  type PlaygroundScene,
  type SceneObject,
} from "@shared/pack.ts";
import { Popover } from "./popover.tsx";
import "./instance-colors-field.css";

type Slots = { modelId: string; slots: ColorSlot[]; unnamed: number };
export type ColorPreview = { ids: string[]; edit: InstanceColorEdit };

/** The colour slots of a model's selected version, as the agent's playground_context lists them. */
function useColorSlots(pack: Pack, modelId: string | undefined): Slots | null {
  const [found, setFound] = useState<Slots | null>(null);
  const model = pack.models.find((item) => item.id === modelId);
  // Slot names come from the selected GLB and the palettes, so either changing refreshes them.
  const key = `${model && selectedRevision(model)?.id}|${JSON.stringify(pack.palettes)}`;
  useEffect(() => {
    if (!modelId) return;
    let current = true;
    window.catkit
      .colorSlots(pack.id, modelId)
      .then((result) => current && setFound({ modelId, ...result }))
      .catch(() => current && setFound({ modelId, slots: [], unnamed: 0 }));
    return () => {
      current = false;
    };
  }, [pack.id, modelId, key]);
  return found?.modelId === modelId ? found : null;
}

const hexPattern = /^#?([0-9a-f]{6})$/i;
const clamp = (value: number) => Math.max(0, Math.min(1, value));

/**
 * The colour slots of the selected copies, each a swatch that opens a picker. Dragging
 * in the picker previews on the copies and saves once on release, so a drag is one
 * undo step. Copies of different models show nothing, since they share no slots.
 */
export function InstanceColorsField({
  pack,
  objects,
  onEdit,
  onPreview,
}: {
  pack: Pack;
  objects: readonly SceneObject[];
  onEdit(change: (scene: PlaygroundScene) => PlaygroundScene, label: string): Promise<void>;
  onPreview(preview: ColorPreview | null): void;
}) {
  const modelId = objects[0]?.modelId;
  const same = objects.every((object) => object.modelId === modelId);
  const found = useColorSlots(pack, same ? modelId : undefined);
  const previewed = useRef(0);
  const model = pack.models.find((item) => item.id === modelId);
  if (!same || !found || (!found.slots.length && !found.unnamed)) return null;
  const palettes = palettesFor(pack.palettes, model && selectedRevision(model)?.paletteId);
  const ids = objects.map((object) => object.id);
  const recolored = objects.some((object) => object.colors);

  const preview = (next: ColorPreview | null) => {
    previewed.current += 1;
    onPreview(next);
  };
  // A save clears the preview it was made from, not one a later drag has started since.
  const apply = (edit: InstanceColorEdit | null, label: string) => {
    const mine = previewed.current;
    return onEdit(
      (scene) => ({ ...scene, objects: recolorObjects(scene.objects, ids, edit) }),
      label,
    ).finally(() => mine === previewed.current && preview(null));
  };

  return (
    <div className="instance-colors" role="group" aria-label="Colours">
      <div className="instance-colors-head">
        <span className="ck-field-label">Colour</span>
        {recolored && (
          <button
            type="button"
            className="plain-icon"
            title={
              objects.length > 1
                ? "Show these copies in their model's own colours"
                : "Show this copy in its model's own colours"
            }
            aria-label="Reset colours"
            onClick={() => void apply(null, "Reset colours")}
          >
            <RotateCcw size={16} />
          </button>
        )}
      </div>
      <ul>
        {found.slots.map((slot) => {
          const override = sharedOverride(objects, slot.name);
          return (
            <SlotRow
              key={slot.name}
              slot={slot}
              override={override}
              palettes={palettes}
              onPreview={(hex) =>
                preview(hex ? { ids, edit: { [slot.name]: { color: hex } } } : null)
              }
              onPick={(value) => void apply({ [slot.name]: value }, `Recolour ${slot.name}`)}
              onReset={() => void apply({ [slot.name]: null }, `Reset ${slot.name}`)}
            />
          );
        })}
      </ul>
      {found.unnamed > 0 && (
        <p className="context-field-hint">
          {found.unnamed === 1
            ? "One material has no name, so its colour can't be set."
            : `${found.unnamed} materials have no name, so their colours can't be set.`}
        </p>
      )}
    </div>
  );
}

function SlotRow({
  slot,
  override,
  palettes,
  onPreview,
  onPick,
  onReset,
}: {
  slot: ColorSlot;
  override: InstanceColor | undefined | "mixed";
  palettes: ReturnType<typeof palettesFor>;
  onPreview(hex: string | null): void;
  onPick(value: InstanceColor): void;
  onReset(): void;
}) {
  const mixed = override === "mixed";
  const shown = mixed ? undefined : (override?.color ?? slot.color);
  const state = mixed ? "Mixed" : shown;
  return (
    <li>
      <Popover
        align="start"
        label={`${slot.name} colour`}
        className="instance-color-picker"
        trigger={({ ref, open, id, toggle }) => (
          <button
            type="button"
            ref={ref}
            className="instance-color-row"
            aria-expanded={open}
            aria-controls={open ? id : undefined}
            aria-label={`${slot.name} colour, ${state}`}
            title={`${slot.name}: ${state}`}
            onClick={toggle}
          >
            <span
              className="instance-color-swatch"
              data-mixed={mixed || undefined}
              style={shown ? ({ background: shown } as CSSProperties) : undefined}
              aria-hidden="true"
            />
            <span className="instance-color-name">{slot.name}</span>
            {slot.kind === "texture" && (
              <span className="instance-color-note" title="The image is tinted as a whole">
                tints texture
              </span>
            )}
          </button>
        )}
      >
        {() => (
          <ColorPicker
            value={shown ?? slot.color}
            saved={shown}
            slot={slot}
            override={mixed ? undefined : override}
            palettes={palettes}
            onPreview={onPreview}
            onPick={onPick}
          />
        )}
      </Popover>
      {(mixed || override) && (
        <button
          type="button"
          className="plain-icon instance-color-reset"
          title={`Show ${slot.name} in the model's own colour`}
          aria-label={`Reset ${slot.name}`}
          onClick={onReset}
        >
          <RotateCcw size={14} />
        </button>
      )}
    </li>
  );
}

/**
 * A saturation/value square, a hue slider, a hex field and the project palette's colours.
 * `value` is where the picker starts; `saved` is the colour every copy has, which is
 * undefined when they differ, so any pick then saves.
 */
function ColorPicker({
  value,
  saved,
  slot,
  override,
  palettes,
  onPreview,
  onPick,
}: {
  value: string;
  saved: string | undefined;
  slot: ColorSlot;
  override: InstanceColor | undefined;
  palettes: ReturnType<typeof palettesFor>;
  onPreview(hex: string | null): void;
  onPick(value: InstanceColor): void;
}) {
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(value));
  const area = useRef<HTMLDivElement>(null);
  const hue = useRef<HTMLInputElement>(null);
  const dragging = useRef(false);
  // A colour is showing on the copies that hasn't been saved or dropped yet.
  const previewing = useRef(false);
  // An arrow key is held on the hue slider: its steps save together on release.
  const keying = useRef(false);
  // What was typed into the hex field and not yet committed.
  const draft = useRef<string | null>(null);
  const latest = useRef({ saved, onPreview, onPick, hex: value });
  latest.current = { saved, onPreview, onPick, hex: hsvToHex(hsv) };
  // The saved colour changed elsewhere (undo, a palette pick): follow it.
  useEffect(() => {
    if (!dragging.current)
      setHsv((current) => (hsvToHex(current) === value ? current : hexToHsv(value)));
  }, [value]);

  /** Moves the picker and previews the colour. */
  const move = (next: Hsv) => {
    setHsv(next);
    draft.current = null;
    previewing.current = true;
    latest.current.hex = hsvToHex(next);
    latest.current.onPreview(latest.current.hex);
  };
  /** Saves a colour, once, unless it is the colour the slot already has. */
  const save = (hex: string) => {
    previewing.current = false;
    draft.current = null;
    if (hex === latest.current.saved) latest.current.onPreview(null);
    else latest.current.onPick({ color: hex });
  };
  /** Saves what the picker previews, if anything is still unsaved. */
  const commit = () => {
    if (previewing.current) save(latest.current.hex);
  };
  const typed = (text: string) => {
    const match = hexPattern.exec(text.trim());
    return match ? `#${match[1]!.toLowerCase()}` : null;
  };
  const at = (event: PointerEvent<HTMLDivElement>): Hsv => {
    const box = area.current!.getBoundingClientRect();
    return [
      hsv[0],
      clamp((event.clientX - box.left) / box.width),
      1 - clamp((event.clientY - box.top) / box.height),
    ];
  };
  useEffect(() => {
    const input = hue.current;
    // React's onChange fires on every step; the native change event fires when a drag
    // is released, wherever the pointer is. A held arrow key fires it per step, so
    // those wait for the key to come up.
    const changed = () => !keying.current && commit();
    input?.addEventListener("change", changed);
    return () => {
      input?.removeEventListener("change", changed);
      // Closed mid-drag or with a hex typed (Escape, a click outside, the selection
      // changing): keep a typed colour, and never leave a preview on the copies.
      const hex = draft.current && typed(draft.current);
      if (hex) save(hex);
      else if (previewing.current) latest.current.onPreview(null);
    };
  }, []);

  const [h, s, v] = hsv;
  return (
    <div className="instance-color-panel">
      <div
        ref={area}
        className="instance-color-area"
        style={{ background: `hsl(${h} 100% 50%)` }}
        role="presentation"
        onPointerDown={(event) => {
          dragging.current = true;
          event.currentTarget.setPointerCapture(event.pointerId);
          move(at(event));
        }}
        onPointerMove={(event) => dragging.current && move(at(event))}
        onPointerUp={(event) => {
          if (!dragging.current) return;
          dragging.current = false;
          const next = at(event);
          move(next);
          save(hsvToHex(next));
        }}
        onPointerCancel={() => {
          dragging.current = false;
          previewing.current = false;
          onPreview(null);
        }}
      >
        <span
          className="instance-color-thumb"
          style={{ left: `${s * 100}%`, top: `${(1 - v) * 100}%` }}
          aria-hidden="true"
        />
      </div>
      <input
        ref={hue}
        className="instance-color-hue"
        type="range"
        aria-label={`${slot.name} hue`}
        min={0}
        max={360}
        step={1}
        value={h}
        onChange={(event) => move([event.currentTarget.valueAsNumber, s, v])}
        // A thumb dragged away and back fires no change event, so release commits too.
        onPointerUp={commit}
        onKeyDown={() => {
          keying.current = true;
        }}
        onKeyUp={() => {
          keying.current = false;
          commit();
        }}
        onBlur={() => {
          keying.current = false;
          commit();
        }}
      />
      <label className="instance-color-hex">
        <span>Hex</span>
        <input
          key={hsvToHex(hsv)}
          aria-label={`${slot.name} hex`}
          defaultValue={hsvToHex(hsv)}
          spellCheck={false}
          maxLength={7}
          onChange={(event) => {
            draft.current = event.currentTarget.value;
          }}
          onBlur={(event) => {
            const hex = typed(event.currentTarget.value);
            if (hex) {
              setHsv(hexToHsv(hex));
              save(hex);
            } else {
              draft.current = null;
              event.currentTarget.value = hsvToHex(hsv);
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
            // Escape closes the picker without keeping what was typed. Closing moves
            // focus away, and that blur would otherwise commit it.
            if (event.key === "Escape") {
              draft.current = null;
              event.currentTarget.value = hsvToHex(hsv);
            }
          }}
        />
      </label>
      {palettes.map((palette) => (
        <div
          key={palette.id}
          className="instance-color-palette"
          role="group"
          aria-label={palette.name}
        >
          <span className="ck-field-label">{palette.name}</span>
          <div>
            {palette.colors.map((entry) => (
              <button
                key={entry.name}
                type="button"
                title={entry.name}
                aria-label={`${entry.name} from ${palette.name}`}
                aria-pressed={isPaletteEntry(override, entry, slot)}
                style={{ background: entry.color }}
                onClick={() => {
                  if (isPaletteEntry(override, entry, slot)) return;
                  setHsv(hexToHsv(entry.color));
                  onPick(pickedColor(slot, entry));
                }}
              />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

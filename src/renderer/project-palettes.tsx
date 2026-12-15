import { useState } from "react";
import { Check, Palette, Pencil, Plus, Trash2, X } from "@/icons.tsx";
import type { Pack } from "@shared/pack.ts";
import { starterPalettes, type ProjectPalette } from "@shared/project-palette.ts";
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu.tsx";
import "./project-palettes.css";

const blankColors: ProjectPalette["colors"] = [
  { name: "Color 1", color: "#606060" },
  { name: "Color 2", color: "#B0B0B0" },
];

/** A strip of colors, each from shadow to highlight. Without a label it is decoration. */
function Swatches({ colors, label }: { colors: ProjectPalette["colors"]; label?: string }) {
  return (
    <span className="palette-swatches" aria-label={label} aria-hidden={!label || undefined}>
      {colors.map((color) => (
        <span
          key={color.name}
          title={label && `${color.name}: ${color.color}`}
          aria-label={label && `${color.name}: ${color.color}`}
          style={{
            background: `linear-gradient(to top, ${color.shadow ?? color.color}, ${color.color}, ${color.highlight ?? color.color})`,
          }}
        />
      ))}
    </span>
  );
}

export function ProjectPalettes({ pack, onChanged }: { pack: Pack; onChanged(): void }) {
  const [draft, setDraft] = useState<ProjectPalette | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await work();
      setDraft(null);
      setDeleteId(null);
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }
  function changeColor(index: number, patch: Partial<ProjectPalette["colors"][number]>) {
    setDraft(
      (current) =>
        current && {
          ...current,
          colors: current.colors.map((color, i) => (i === index ? { ...color, ...patch } : color)),
        },
    );
  }
  function startDraft(from: Omit<ProjectPalette, "id">) {
    setError(null);
    setDeleteId(null);
    setDraft({ ...structuredClone(from), id: crypto.randomUUID() });
  }
  return (
    <section className="library-section project-palettes" aria-label="Project palettes">
      <div className="library-section-heading">
        <h2>
          <Palette size={14} aria-hidden="true" /> Palettes
        </h2>
        <Menu>
          <MenuTrigger
            className="library-icon-button"
            title="Add palette"
            aria-label="Add palette"
            disabled={!!draft || busy || (pack.palettes?.length ?? 0) >= 16}
          >
            <Plus size={14} />
          </MenuTrigger>
          <MenuContent align="end">
            <MenuGroup>
              <MenuLabel>Start from</MenuLabel>
              {starterPalettes.map((starter) => (
                <MenuItem
                  key={starter.name}
                  className="palette-starter"
                  rich
                  onClick={() => startDraft(starter)}
                >
                  <span>{starter.name}</span>
                  <Swatches colors={starter.colors} />
                </MenuItem>
              ))}
            </MenuGroup>
            <MenuSeparator />
            <MenuItem onClick={() => startDraft({ name: "New palette", colors: blankColors })}>
              Blank
            </MenuItem>
          </MenuContent>
        </Menu>
      </div>
      {!draft && !pack.palettes?.length && (
        <p className="palette-note">
          Shared colors and gradients for new models. Add a palette to give the agent a consistent
          starting point.
        </p>
      )}
      {!draft &&
        pack.palettes?.map((palette) => (
          <div className="palette-resource" key={palette.id}>
            <div className="palette-title">
              <strong>{palette.name}</strong>
              <button
                className="library-icon-button"
                type="button"
                aria-label={`Edit ${palette.name}`}
                onClick={() => {
                  setError(null);
                  setDraft(structuredClone(palette));
                }}
              >
                <Pencil size={13} />
              </button>
              <button
                className="library-icon-button"
                type="button"
                aria-label={`Remove ${palette.name}`}
                onClick={() => setDeleteId(palette.id)}
              >
                <Trash2 size={13} />
              </button>
            </div>
            <Swatches colors={palette.colors} label={`${palette.name} colors`} />
            {deleteId === palette.id && (
              <div className="palette-confirm">
                <p>Remove this palette? Existing models keep their textures.</p>
                <button
                  type="button"
                  className="library-button"
                  disabled={busy}
                  onClick={() => setDeleteId(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="library-button"
                  disabled={busy}
                  onClick={() => void run(() => window.catkit.deletePalette(pack.id, palette.id))}
                >
                  Remove
                </button>
              </div>
            )}
          </div>
        ))}
      {draft && (
        <form
          className="palette-editor"
          onSubmit={(event) => {
            event.preventDefault();
            void run(() => window.catkit.savePalette(pack.id, draft));
          }}
        >
          <label>
            Palette name
            <input
              autoFocus
              maxLength={100}
              required
              value={draft.name}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
          </label>
          <p className="palette-note">
            Each row defines shadow, base, and highlight colors. Keep all three equal for a flat
            swatch.
          </p>
          <div className="palette-editor-colors">
            {draft.colors.map((color, index) => (
              <div className="palette-color-row" key={index}>
                <input
                  aria-label={`Color ${index + 1} name`}
                  maxLength={60}
                  required
                  value={color.name}
                  onChange={(event) => changeColor(index, { name: event.target.value })}
                />
                {(["shadow", "color", "highlight"] as const).map((property) => (
                  <input
                    key={property}
                    type="color"
                    aria-label={`${color.name} ${property === "color" ? "base" : property}`}
                    title={`${property === "color" ? "Base" : property}: ${color[property] ?? color.color}`}
                    value={color[property] ?? color.color}
                    onChange={(event) => changeColor(index, { [property]: event.target.value })}
                  />
                ))}
                <button
                  type="button"
                  className="library-icon-button"
                  aria-label={`Remove color ${index + 1}`}
                  disabled={draft.colors.length <= 2}
                  onClick={() =>
                    setDraft({ ...draft, colors: draft.colors.filter((_, i) => i !== index) })
                  }
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
          <button
            type="button"
            className="library-button"
            disabled={draft.colors.length >= 32 || busy}
            onClick={() =>
              setDraft({
                ...draft,
                colors: [
                  ...draft.colors,
                  { name: `Color ${draft.colors.length + 1}`, color: "#808080" },
                ],
              })
            }
          >
            <Plus size={13} /> Add color
          </button>
          <p className="palette-note">
            Changes apply when the agent creates or edits a model. Saved versions keep their
            embedded palette.
          </p>
          <div className="library-editor-actions">
            <button
              className="library-button"
              type="button"
              disabled={busy}
              onClick={() => {
                setDraft(null);
                setError(null);
              }}
            >
              Cancel
            </button>
            <button className="library-button library-button-primary" type="submit" disabled={busy}>
              <Check size={14} /> {busy ? "Saving…" : "Save palette"}
            </button>
          </div>
        </form>
      )}
      {error && (
        <p className="library-dialog-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

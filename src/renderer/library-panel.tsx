import { useEffect, useId, useState, type ReactNode } from "react";
import { Pencil, X } from "@/icons.tsx";
import type { Pack } from "@shared/pack.ts";
import { studioTabId, type StudioView } from "./inspector-rail.tsx";
import { ReferenceSection } from "./reference-section.tsx";
import { DocumentSection } from "./document-section.tsx";
import { ProjectPalettes } from "./project-palettes.tsx";
import { PackNotes } from "./pack-notes.tsx";
import { InspectorTabs } from "./inspector-tabs.tsx";
import { OptionalNumberField } from "./inspector-fields.tsx";
import { DEFAULT_TRIANGLE_BUDGET, TRIANGLE_BUDGET_RANGE } from "@shared/triangle-budget.ts";
import "@/library-panel.css";

export type { StudioView };

interface LibraryPanelProps {
  pack: Pack;
  context: ReactNode;
  /** The view shown, chosen on the inspector rail. */
  view: StudioView;
  onPackChanged(): void;
}

/** The inspector: the rail's Playground, Model or Pack view. */
export function LibraryPanel({ pack, context, view, onPackChanged }: LibraryPanelProps) {
  const [styleEditing, setStyleEditing] = useState(false);
  const [styleDraft, setStyleDraft] = useState(pack.styleNotes);
  const [savingStyle, setSavingStyle] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const styleId = useId();

  useEffect(() => {
    if (!styleEditing) setStyleDraft(pack.styleNotes);
  }, [pack.styleNotes, styleEditing]);
  useEffect(() => {
    setStyleEditing(false);
    setError(null);
  }, [pack.id]);

  async function saveStyle(): Promise<void> {
    setSavingStyle(true);
    setError(null);
    try {
      await window.catkit.updatePack(pack.id, { styleNotes: styleDraft.trim() });
      setStyleEditing(false);
      onPackChanged();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSavingStyle(false);
    }
  }

  async function saveBudget(triangleBudget: number | null): Promise<void> {
    setError(null);
    try {
      await window.catkit.updatePack(pack.id, { triangleBudget });
      onPackChanged();
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  return (
    <aside className="library-panel" role="tabpanel" aria-labelledby={studioTabId(view)}>
      <div className="library-scroll" key={view}>
        {view !== "pack" ? (
          context
        ) : (
          <InspectorTabs
            storageKey="pack"
            tabs={[
              {
                id: "style",
                label: "Style",
                content: (
                  <>
                    <div className="library-pack-heading">
                      <strong>{pack.name}</strong>
                      <span>
                        {pack.models.length} models · {pack.references.length} references
                      </span>
                    </div>
                    <section className="library-section" aria-labelledby="library-style-title">
                      <div className="library-section-heading">
                        <h2 id="library-style-title">Style</h2>
                        {!styleEditing && (
                          <button
                            className="library-icon-button"
                            type="button"
                            onClick={() => setStyleEditing(true)}
                            aria-label="Edit style"
                            title="Edit style"
                          >
                            <Pencil size={14} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                      {styleEditing ? (
                        <div className="library-style-editor">
                          <label className="library-visually-hidden" htmlFor={styleId}>
                            Style direction
                          </label>
                          <textarea
                            id={styleId}
                            autoFocus
                            value={styleDraft}
                            onChange={(event) => setStyleDraft(event.target.value)}
                            placeholder="Shape language, materials, palette, and mood…"
                            rows={7}
                          />
                          <div className="library-editor-actions">
                            <button
                              type="button"
                              className="library-button"
                              onClick={() => {
                                setStyleDraft(pack.styleNotes);
                                setStyleEditing(false);
                              }}
                              disabled={savingStyle}
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              className="library-button library-button-primary"
                              onClick={() => void saveStyle()}
                              disabled={savingStyle}
                            >
                              Save
                            </button>
                          </div>
                        </div>
                      ) : pack.styleNotes ? (
                        <button
                          type="button"
                          className="library-style-copy"
                          onClick={() => setStyleEditing(true)}
                          title="Edit style"
                        >
                          {pack.styleNotes}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="library-empty-action"
                          onClick={() => setStyleEditing(true)}
                        >
                          Describe the visual direction
                        </button>
                      )}
                    </section>
                    <section className="library-section" aria-labelledby="library-budget-title">
                      <div className="library-section-heading">
                        <h2 id="library-budget-title">Triangle budget</h2>
                      </div>
                      <OptionalNumberField
                        label="Pack budget"
                        value={pack.triangleBudget}
                        placeholder={`${DEFAULT_TRIANGLE_BUDGET.toLocaleString("en-US")} · default`}
                        min={TRIANGLE_BUDGET_RANGE[0]}
                        max={TRIANGLE_BUDGET_RANGE[1]}
                        onChange={(triangleBudget) => void saveBudget(triangleBudget)}
                      />
                      <p className="inspector-hint">
                        The most triangles a model may have. A model can set its own in its
                        inspector. Tripo generations start from it.
                      </p>
                    </section>
                    <PackNotes pack={pack} onChanged={onPackChanged} />
                  </>
                ),
              },
              {
                id: "palettes",
                label: "Palettes",
                content: <ProjectPalettes pack={pack} onChanged={onPackChanged} />,
              },
              {
                id: "references",
                label: "References",
                content: (
                  <>
                    <ReferenceSection
                      packId={pack.id}
                      references={pack.references}
                      onChanged={onPackChanged}
                    />
                    <DocumentSection
                      packId={pack.id}
                      documents={pack.documents ?? []}
                      onChanged={onPackChanged}
                    />
                  </>
                ),
              },
            ]}
          />
        )}
      </div>
      {error && (
        <div className="library-error" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss error">
            <X size={14} />
          </button>
        </div>
      )}
    </aside>
  );
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

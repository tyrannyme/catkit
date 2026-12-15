import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type InputHTMLAttributes,
  type ReactNode,
  type RefObject,
} from "react";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { ArrowDownToLine, Focus, MoreHorizontal, Pencil, Plus, Trash2 } from "@/icons.tsx";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu.tsx";
import { ScrubNumberField, XyzField } from "@/components/ui/number-field.tsx";
import { InspectorTabs } from "./inspector-tabs.tsx";
import { DeleteModelsDialog } from "./delete-models-dialog.tsx";
import type { ModelPatch, Pack, PackModel, PlaygroundScene, SceneObject } from "@shared/pack.ts";
import { TagInput } from "./tag-input.tsx";
import { ReferenceSection } from "./reference-section.tsx";
import { ModelCollisionField } from "./model-collision-field.tsx";
import { ModelTextures } from "./model-textures.tsx";
import { ModelComplexity } from "./model-complexity.tsx";
import { ModelRules } from "./model-rules.tsx";
import { ReviewSummary, RevisionStrip } from "./model-overview.tsx";
import { SceneOutline } from "./scene-outline.tsx";
import {
  applySceneSettings,
  withHdriSun,
  type SceneSettingsPatch,
} from "@shared/scene-environment.ts";
import { WorldInspector } from "./world-inspector.tsx";
import { InspectorSection } from "./inspector-fields.tsx";
import { SelectionInspector } from "./selection-inspector.tsx";
import { InstanceColorsField, type ColorPreview } from "./instance-colors-field.tsx";
import "./context-inspector.css";

type Props = {
  pack: Pack;
  mode: "model" | "playground";
  model: PackModel | undefined;
  scene: PlaygroundScene;
  /** The selected scene objects, in the order they were picked. */
  selectedObjects: SceneObject[];
  onChanged(): void;
  onAddModel(): void;
  onImportVersion(): void;
  /** Opens Generate with Tripo for the model. */
  onGenerateVersion(modelId: string): void;
  onSelectObjects(ids: string[]): void;
  onDuplicateSelection(): void;
  onToggleSelectionHidden(): void;
  onRemoveSelection(): void;
  onGroupSelection(): void;
  onUngroupSelection(): void;
  onPlaceObject(id: string): Promise<void>;
  onFocusObject(id: string): Promise<void>;
  onEditScene(change: (scene: PlaygroundScene) => PlaygroundScene, label?: string): Promise<void>;
  /** Shows unsaved scene settings in the viewport while a control is dragged. */
  onPreviewScene(patch: SceneSettingsPatch | null): void;
  /** Shows unsaved colours on copies in the viewport while a picker is dragged. */
  onPreviewColors(preview: ColorPreview | null): void;
  /** The scene picker, shown at the top of the Scene tab. */
  scenePicker?: ReactNode;
};

export function ContextInspector({
  pack,
  mode,
  model,
  scene,
  selectedObjects,
  onChanged,
  onAddModel,
  onImportVersion,
  onGenerateVersion,
  onSelectObjects,
  onDuplicateSelection,
  onToggleSelectionHidden,
  onRemoveSelection,
  onGroupSelection,
  onUngroupSelection,
  onPlaceObject,
  onFocusObject,
  onEditScene,
  onPreviewScene,
  onPreviewColors,
  scenePicker,
}: Props) {
  const briefInput = useRef<HTMLTextAreaElement>(null);
  const [brief, setBrief] = useDraft(model?.id, model?.brief ?? "", briefInput);
  const [error, setError] = useState<string | null>(null);
  const [renamingModel, setRenamingModel] = useState(false);
  const [nameDraft, setNameDraft] = useState(model?.name ?? "");
  const [confirmDeleteModel, setConfirmDeleteModel] = useState(false);
  const selectedObject = selectedObjects.length === 1 ? selectedObjects[0] : undefined;

  // A brief longer than its three lines fades out, so it reads as cut off.
  const [briefClipped, setBriefClipped] = useState(false);
  useLayoutEffect(() => {
    const element = briefInput.current;
    if (!element) return;
    const measure = () => setBriefClipped(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [brief, model?.id]);
  useEffect(() => {
    setNameDraft(model?.name ?? "");
    setRenamingModel(false);
    setConfirmDeleteModel(false);
  }, [model?.id, model?.name]);

  async function run(work: () => Promise<unknown>): Promise<void> {
    try {
      setError(null);
      await work();
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  function patchModel(patch: ModelPatch): void {
    if (!model) return;
    void run(() => window.catkit.updateModel(pack.id, model.id, patch));
  }

  function patchScene(patch: SceneSettingsPatch): void {
    void run(() => onEditScene((current) => applySceneSettings(current, patch))).finally(() =>
      onPreviewScene(null),
    );
  }

  /** Copies the HDRI into the pack, then lights the scene with it. */
  function importHdri(file: File): void {
    void run(async () => {
      const { pack: imported, hdri } = await window.catkit.importHdri(pack.id, file);
      await onEditScene((current) =>
        applySceneSettings(current, {
          environment: withHdriSun(current, { hdri: { path: hdri.path } }, imported.hdris),
        }),
      );
    });
  }

  /** Throws when a scene still uses the HDRI; the confirm dialog shows why. */
  async function removeHdri(path: string): Promise<void> {
    await window.catkit.removeHdri(pack.id, path);
    onChanged();
  }

  function patchObject(patch: Partial<SceneObject>): void {
    if (!selectedObject) return;
    void run(() =>
      onEditScene((current) => ({
        ...current,
        objects: current.objects.map((item) =>
          item.id === selectedObject.id ? { ...item, ...patch } : item,
        ),
      })),
    );
  }

  function editObjectColors(
    change: (scene: PlaygroundScene) => PlaygroundScene,
    label: string,
  ): Promise<void> {
    return run(() => onEditScene(change, label));
  }

  const modelName = selectedObject
    ? (pack.models.find((item) => item.id === selectedObject.modelId)?.name ?? "Object")
    : null;

  const modelTabs = model && [
    {
      id: "model",
      label: "Model",
      content: (
        <>
          <div className="context-heading">
            <h2 title={model.name}>{model.name}</h2>
          </div>
          {renamingModel && (
            <form
              className="context-model-rename"
              onSubmit={(event) => {
                event.preventDefault();
                if (!nameDraft.trim()) return;
                void run(() =>
                  window.catkit.updateModel(pack.id, model.id, { name: nameDraft.trim() }),
                );
                setRenamingModel(false);
              }}
            >
              <label htmlFor="context-model-name">Model name</label>
              <input
                id="context-model-name"
                autoFocus
                maxLength={120}
                value={nameDraft}
                onChange={(event) => setNameDraft(event.target.value)}
              />
              <div className="context-model-actions">
                <button
                  type="button"
                  className="small-button"
                  onClick={() => setRenamingModel(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="small-button" disabled={!nameDraft.trim()}>
                  Save name
                </button>
              </div>
            </form>
          )}
          <fieldset className="context-field context-status">
            <legend className="library-visually-hidden">Status</legend>
            <div className="context-status-options">
              {(
                [
                  ["planned", "Planned"],
                  ["in-progress", "In progress"],
                  ["ready", "Ready"],
                ] as const
              ).map(([value, label]) => (
                <label key={value} className={model.status === value ? "active" : ""}>
                  <input
                    type="radio"
                    name={`model-status-${model.id}`}
                    value={value}
                    checked={model.status === value}
                    onChange={() => patchModel({ status: value })}
                  />
                  <span className={`status-dot ${value}`} aria-hidden="true" />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
          <RevisionStrip
            packId={pack.id}
            model={model}
            onSelect={(selectedRevisionId) => patchModel({ selectedRevisionId })}
            onImport={onImportVersion}
            onGenerate={() => onGenerateVersion(model.id)}
          />
          <ReviewSummary model={model} />
          <ModelComplexity packId={pack.id} model={model} />
          <ModelRules
            pack={pack}
            model={model}
            onTriangleBudget={(triangleBudget) => patchModel({ triangleBudget })}
          />
        </>
      ),
    },
    {
      id: "brief",
      label: "Brief",
      content: (
        <>
          <label className="context-field">
            Brief
            <textarea
              ref={briefInput}
              className="context-brief"
              data-clipped={briefClipped || undefined}
              value={brief}
              onChange={(event) => setBrief(event.target.value)}
              onBlur={() => {
                if (brief !== model.brief) patchModel({ brief });
              }}
              placeholder="Shape, materials, colors, purpose…"
              rows={3}
            />
          </label>
          <div className="context-field">
            <span>Tags</span>
            <TagInput key={model.id} value={model.tags} onChange={(tags) => patchModel({ tags })} />
          </div>
          <ReferenceSection
            packId={pack.id}
            modelId={model.id}
            references={model.references}
            onChanged={onChanged}
          />
        </>
      ),
    },
    {
      id: "details",
      label: "Details",
      content: (
        <div className="context-model-sections">
          <ModelTextures packId={pack.id} model={model} />
          <InspectorSection
            title="Release"
            open
            hint={[model.folder, model.role === "scene-support" ? "Scene support" : undefined]
              .filter(Boolean)
              .join(" · ")}
          >
            <label className="context-field">
              Folder
              <DraftInput
                key={`${model.id}-folder`}
                value={model.folder ?? ""}
                placeholder="e.g. props/market"
                onSave={(folder) => patchModel({ folder })}
              />
            </label>
            <p className="context-field-hint">
              Groups the Assets panel and the files in a release.
            </p>
            <label className="context-field">
              Release role
              <Select
                value={model.role ?? "deliverable"}
                onValueChange={(value) =>
                  patchModel({ role: value as "deliverable" | "scene-support" })
                }
              >
                <SelectTrigger aria-label="Release role">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="deliverable">Deliverable</SelectItem>
                  <SelectItem value="scene-support">Scene support</SelectItem>
                </SelectContent>
              </Select>
            </label>
            <p className="context-field-hint">
              Releases include every deliverable. Scene support stays out of them, but can still be
              placed in scenes.
            </p>
            <ModelCollisionField
              packId={pack.id}
              model={model}
              onChange={(collision) => patchModel({ collision })}
            />
          </InspectorSection>
          <InspectorSection
            title="Provenance"
            hint={model.provenance?.license || model.provenance?.author || undefined}
          >
            {(
              [
                ["author", "Author", "Artist or source"],
                ["license", "License", "e.g. CC0"],
                ["sourceUrl", "Source URL", "https://…"],
              ] as const
            ).map(([field, label, placeholder]) => (
              <label className="context-field" key={field}>
                {label}
                <DraftInput
                  key={`${model.id}-${field}`}
                  value={model.provenance?.[field] ?? ""}
                  placeholder={placeholder}
                  onSave={(value) =>
                    patchModel({ provenance: { ...model.provenance, [field]: value } })
                  }
                />
              </label>
            ))}
          </InspectorSection>
        </div>
      ),
    },
  ];

  const selectedModelName = selectedObject && modelName;
  const sceneTabs = [
    {
      id: "scene",
      label: "Scene",
      content: (
        <>
          {scenePicker}
          <SceneOutline
            pack={pack}
            scene={scene}
            selectedIds={selectedObjects.map((item) => item.id)}
            onSelect={onSelectObjects}
            onEdit={onEditScene}
            onDuplicate={onDuplicateSelection}
            onGroup={onGroupSelection}
            onUngroup={onUngroupSelection}
            onError={setError}
          />
          {selectedObjects.length > 1 && (
            <SelectionInspector
              scene={scene}
              objects={selectedObjects}
              onEdit={(change) => void run(() => onEditScene(change))}
              onToggleHidden={onToggleSelectionHidden}
              onGroup={onGroupSelection}
              onUngroup={onUngroupSelection}
              onRemove={onRemoveSelection}
              colors={
                <InstanceColorsField
                  pack={pack}
                  objects={selectedObjects}
                  onEdit={editObjectColors}
                  onPreview={onPreviewColors}
                />
              }
            />
          )}
          {selectedObject && (
            <InspectorSection
              title={selectedModelName ?? "Object"}
              open
              actions={
                <>
                  <button
                    type="button"
                    className="plain-icon"
                    title="Focus camera here: keep this subject sharp and soften objects nearer or farther away"
                    aria-label="Focus camera here"
                    disabled={selectedObject.hidden === true}
                    onClick={() => void run(() => onFocusObject(selectedObject.id))}
                  >
                    <Focus size={16} />
                  </button>
                  <button
                    type="button"
                    className="plain-icon"
                    aria-label={`Remove ${modelName} from the scene`}
                    title="Remove from the scene"
                    onClick={onRemoveSelection}
                  >
                    <Trash2 size={16} />
                  </button>
                </>
              }
            >
              <div className="context-selection">
                {selectedObject.attached && (
                  <p
                    className="context-field-hint"
                    title="Move this piece on its own to detach it."
                  >
                    Attached to {selectedObject.attached.spot}
                  </p>
                )}
                <XyzField
                  key={`${selectedObject.id}-position`}
                  label="Position"
                  value={selectedObject.position}
                  step={0.25}
                  onCommit={(position) => patchObject({ position })}
                />
                <XyzField
                  key={`${selectedObject.id}-rotation`}
                  label="Rotation"
                  unit="°"
                  value={
                    selectedObject.rotation.map((radians) => (radians * 180) / Math.PI) as [
                      number,
                      number,
                      number,
                    ]
                  }
                  step={15}
                  onCommit={(degrees) =>
                    patchObject({
                      rotation: degrees.map((value) => (value * Math.PI) / 180) as [
                        number,
                        number,
                        number,
                      ],
                    })
                  }
                />
                <div className="ck-xyz" role="group" aria-label="Scale">
                  <span className="ck-field-label">Scale</span>
                  <ScrubNumberField
                    key={`${selectedObject.id}-scale`}
                    className="context-scale"
                    label="Scale"
                    axis="⇲"
                    value={selectedObject.scale}
                    min={0.05}
                    step={0.1}
                    onCommit={(scale) => patchObject({ scale })}
                  />
                </div>
                <InstanceColorsField
                  pack={pack}
                  objects={selectedObjects}
                  onEdit={editObjectColors}
                  onPreview={onPreviewColors}
                />
                {scene.terrain && (
                  <button
                    type="button"
                    className="small-button"
                    onClick={() => void run(() => onPlaceObject(selectedObject.id))}
                  >
                    <ArrowDownToLine size={14} />
                    Place on terrain
                  </button>
                )}
              </div>
            </InspectorSection>
          )}
        </>
      ),
    },
    {
      id: "lighting",
      label: "Lighting",
      content: (
        <WorldInspector
          part="lighting"
          packId={pack.id}
          hdris={pack.hdris}
          scene={scene}
          scenes={pack.scenes}
          onChange={patchScene}
          onPreview={onPreviewScene}
          onImportHdri={importHdri}
          onRemoveHdri={removeHdri}
        />
      ),
    },
    {
      id: "world",
      label: "World",
      content: (
        <WorldInspector
          part="world"
          effectSets={pack.effectSets}
          effectParent={selectedObject}
          effectModel={pack.models.find((m) => m.id === selectedObject?.modelId)}
          packId={pack.id}
          hdris={pack.hdris}
          scene={scene}
          scenes={pack.scenes}
          onChange={patchScene}
          onPreview={onPreviewScene}
          onImportHdri={importHdri}
          onRemoveHdri={removeHdri}
        />
      ),
    },
  ];

  return (
    <section
      className="context-inspector"
      aria-label={mode === "model" ? "Model inspector" : "Scene inspector"}
    >
      {mode === "model" ? (
        modelTabs ? (
          <InspectorTabs
            storageKey="model"
            tabs={modelTabs}
            actions={
              <Menu>
                <MenuTrigger className="plain-icon" aria-label={`${model.name} actions`}>
                  <MoreHorizontal size={16} />
                </MenuTrigger>
                <MenuContent align="end">
                  <MenuItem icon={<Pencil size={16} />} onClick={() => setRenamingModel(true)}>
                    Rename…
                  </MenuItem>
                  <MenuItem icon={<Trash2 size={16} />} onClick={() => setConfirmDeleteModel(true)}>
                    Delete model…
                  </MenuItem>
                </MenuContent>
              </Menu>
            }
          />
        ) : (
          <div className="context-empty">
            <p className="inspector-hint">
              Select a model in Assets, ask CatKit for one in chat, or add one here.
            </p>
            <button className="small-button" type="button" onClick={onAddModel}>
              <Plus size={15} aria-hidden="true" /> New model
            </button>
          </div>
        )
      ) : (
        <InspectorTabs storageKey="scene" tabs={sceneTabs} />
      )}
      {confirmDeleteModel && model && (
        <DeleteModelsDialog
          pack={pack}
          models={[model]}
          onClose={() => setConfirmDeleteModel(false)}
          onDeleted={async () => onChanged()}
        />
      )}
      {error && (
        <p className="context-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/**
 * A field's text, following `value` until the user edits it: a reload that changes the value
 * while the field has focus and unsaved text keeps the text as typed, and blur saves it.
 */
function useDraft(
  scope: string | undefined,
  value: string,
  field: RefObject<HTMLElement | null>,
): [string, (draft: string) => void] {
  const [draft, setDraft] = useState(value);
  const synced = useRef({ scope, value });
  useEffect(() => {
    const previous = synced.current;
    synced.current = { scope, value };
    const typing = previous.scope === scope && document.activeElement === field.current;
    setDraft((current) => (typing && current !== previous.value ? current : value));
  }, [scope, value, field]);
  return [draft, setDraft];
}

/** A text field that saves its trimmed text on blur, and keeps what the user is typing. */
function DraftInput({
  value,
  onSave,
  ...props
}: {
  value: string;
  onSave(value: string): void;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "onBlur">) {
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useDraft(undefined, value, input);
  return (
    <input
      {...props}
      ref={input}
      type="text"
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        const next = draft.trim();
        if (next !== value) onSave(next);
      }}
    />
  );
}

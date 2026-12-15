import { useRef, useState } from "react";
import { Globe, Import, Trash2, TriangleAlert } from "@/icons.tsx";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog.tsx";
import type { PackHdri, PlaygroundScene } from "@shared/pack.ts";
import { hdriSunSettings, largeHdriBytes, maxHdriBytes } from "@shared/hdri.ts";
import {
  withHdriSun,
  type SceneEnvironmentPatch,
  type SceneHdri,
  type SceneSettingsPatch,
} from "@shared/scene-environment.ts";
import { InspectorSection, SliderField } from "./inspector-fields.tsx";
import { assetUrl } from "./asset-url.ts";

const megabytes = (bytes: number) => `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;

function HdriPreview({ packId, hdri }: { packId: string; hdri: PackHdri }) {
  return (
    <span className="hdri-swatch" aria-hidden="true">
      <img src={assetUrl(packId, hdri.previewPath)} alt="" decoding="async" draggable={false} />
    </span>
  );
}

/**
 * The destructive alert for removing an HDRI from the pack. The store refuses one a
 * scene is lit by, so then it names the scenes and offers no removal.
 */
function RemoveHdriDialog({
  packId,
  hdri,
  usedBy,
  onRemove,
  onClose,
}: {
  packId: string;
  hdri: PackHdri;
  usedBy: readonly string[];
  onRemove(path: string): Promise<void>;
  onClose(): void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const used = usedBy.length > 0;

  async function remove(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await onRemove(hdri.path);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setBusy(false);
    }
  }

  return (
    <AlertDialog
      open
      initialFocus={cancel}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <div className="ck-alert-heading">
        <AlertDialogTitle>
          {used ? `${hdri.name} is in use` : `Remove ${hdri.name}?`}
        </AlertDialogTitle>
        <TriangleAlert size={20} className="ck-alert-icon" />
      </div>
      <div className="delete-models-what">
        <HdriPreview packId={packId} hdri={hdri} />
        <AlertDialogDescription>
          {used ? (
            <>
              <strong>{usedBy.join(", ")}</strong> {usedBy.length === 1 ? "is" : "are"} lit by it.
              Choose another HDRI or turn it off there first.
            </>
          ) : (
            <>
              The {hdri.width} × {hdri.height} map ({megabytes(hdri.bytes)}) and its preview are
              deleted from the pack. No scene uses it.
            </>
          )}
        </AlertDialogDescription>
      </div>
      {!used && (
        <p className="delete-models-note">
          Backups made before now still have it. Import the file again to get it back.
        </p>
      )}
      {error && <p className="modal-error">{error}</p>}
      <div className="ck-dialog-actions">
        <button
          ref={cancel}
          type="button"
          className="secondary-button"
          onClick={onClose}
          disabled={busy}
        >
          {used ? "Close" : "Cancel"}
        </button>
        {!used && (
          <button
            type="button"
            className="negative-button"
            onClick={() => void remove()}
            disabled={busy}
          >
            <Trash2 size={16} />
            Remove HDRI
          </button>
        )}
      </div>
    </AlertDialog>
  );
}

/**
 * The scene's HDRI: pick one of the pack's (or import one), then turn it and set its
 * strength. The sun follows the map, so shadows keep falling from the sun the user sees.
 */
export function HdriInspector({
  packId,
  hdris,
  scene,
  scenes,
  onChange,
  onPreview,
  onImport,
  onRemove,
}: {
  packId: string;
  hdris: readonly PackHdri[];
  /** The open scene. */
  scene: PlaygroundScene;
  /** Every scene in the pack, to tell which ones an HDRI lights. */
  scenes: readonly PlaygroundScene[];
  onChange(patch: SceneSettingsPatch): void;
  onPreview(patch: SceneSettingsPatch | null): void;
  onImport(file: File): void;
  onRemove(path: string): Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [removing, setRemoving] = useState<PackHdri | null>(null);
  const settings = scene.environment?.hdri;
  const entry = settings && hdris.find((item) => item.path === settings.path);
  const patch = (hdri: SceneEnvironmentPatch["hdri"]): SceneSettingsPatch => ({
    environment: withHdriSun(scene, { hdri }, hdris),
  });
  const set = (hdri: Partial<SceneHdri>) => onChange(patch(hdri));
  const preview =
    <K extends "rotation" | "intensity" | "blur">(key: K) =>
    (value: number | null) =>
      onPreview(value === null ? null : patch({ [key]: value }));
  return (
    <InspectorSection
      title="HDRI"
      icon={<Globe size={15} />}
      hint={entry?.name ?? (settings ? "Missing" : "Off")}
      actions={
        <button
          type="button"
          className="small-button"
          onClick={() => input.current?.click()}
          title={`Import a .hdr or .exr file, up to ${megabytes(maxHdriBytes)}`}
        >
          <Import size={14} />
          Import
        </button>
      }
    >
      <input
        ref={input}
        type="file"
        accept=".hdr,.exr"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) onImport(file);
        }}
      />
      {hdris.length === 0 ? (
        <p className="inspector-hint">
          Light the scene with an HDR environment map (.hdr or .exr, up to {megabytes(maxHdriBytes)}
          ). It is copied into the pack, so releases and backups carry it. A 2K or 4K map is plenty.
        </p>
      ) : (
        <div className="environment-moods hdri-choices" role="group" aria-label="HDRIs">
          <button
            type="button"
            aria-pressed={!settings}
            onClick={() => onChange({ environment: { hdri: null } })}
          >
            <span className="hdri-swatch hdri-off" aria-hidden="true" />
            Off
          </button>
          {hdris.map((hdri) => (
            <div key={hdri.path} className="hdri-tile">
              <button
                type="button"
                aria-pressed={settings?.path === hdri.path}
                title={hdri.name}
                onClick={() => set({ path: hdri.path })}
              >
                <HdriPreview packId={packId} hdri={hdri} />
                <span className="hdri-name">{hdri.name}</span>
              </button>
              <button
                type="button"
                className="hdri-remove"
                aria-label={`Remove ${hdri.name}`}
                title="Remove from the pack"
                onClick={() => setRemoving(hdri)}
              >
                <Trash2 size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
      {settings && (
        <>
          <SliderField
            label="HDRI rotation"
            value={settings.rotation ?? 0}
            min={-180}
            max={180}
            step={1}
            onChange={(rotation) => set({ rotation })}
            onPreview={preview("rotation")}
          />
          <SliderField
            label="HDRI strength"
            value={settings.intensity ?? 1}
            min={0}
            max={4}
            step={0.05}
            onChange={(intensity) => set({ intensity })}
            onPreview={preview("intensity")}
          />
          <label className="inspector-check">
            <input
              type="checkbox"
              checked={settings.background !== false}
              onChange={(event) => set({ background: event.target.checked })}
            />
            Show as backdrop
          </label>
          {settings.background !== false && (
            <SliderField
              label="Backdrop blur"
              value={settings.blur ?? 0}
              min={0}
              max={1}
              step={0.05}
              onChange={(blur) => set({ blur })}
              onPreview={preview("blur")}
            />
          )}
          <label className="inspector-check">
            <input
              type="checkbox"
              checked={settings.modelView === true}
              onChange={(event) => set({ modelView: event.target.checked })}
            />
            Light the Model view too
          </label>
          {entry?.sun ? (
            <div className="hdri-sun">
              <button
                type="button"
                className="small-button"
                onClick={() =>
                  onChange({
                    environment: hdriSunSettings(entry.sun!, settings.rotation, settings.intensity),
                  })
                }
              >
                Match sun to HDRI
              </button>
              <span className="inspector-hint">
                The sun turns with the HDRI, and its strength scales the sun too.
              </span>
            </div>
          ) : (
            entry && (
              <p className="inspector-hint">
                No strong sun in this HDRI. Soften or lower the sun for overcast light.
              </p>
            )
          )}
          {entry ? (
            <p className="inspector-hint hdri-facts">
              {entry.width} × {entry.height} · {megabytes(entry.bytes)}
              {entry.provenance?.license && ` · ${entry.provenance.license}`}
              {entry.provenance?.author && ` · ${entry.provenance.author}`}
              {entry.bytes > largeHdriBytes &&
                `. Releases and backups grow by ${megabytes(entry.bytes)}.`}
            </p>
          ) : (
            <p className="inspector-hint">
              The pack has no HDRI at {settings.path}. Choose another or turn it off.
            </p>
          )}
        </>
      )}
      {removing && (
        <RemoveHdriDialog
          packId={packId}
          hdri={removing}
          usedBy={scenes
            .filter((item) => item.environment?.hdri?.path === removing.path)
            .map((item) => item.name)}
          onRemove={onRemove}
          onClose={() => setRemoving(null)}
        />
      )}
    </InspectorSection>
  );
}

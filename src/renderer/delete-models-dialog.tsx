import { useRef, useState } from "react";
import type { Pack, PackModel } from "@shared/pack.ts";
import { sceneUsage } from "@shared/model-usage.ts";
import { Layers3, Trash2, TriangleAlert } from "@/icons.tsx";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog.tsx";
import { ModelThumbnail } from "./model-thumbnail.tsx";

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/**
 * The destructive alert for deleting models (board 12): it says exactly what goes and
 * what else changes, counted from the scenes, and focus starts on Cancel.
 */
export function DeleteModelsDialog({
  pack,
  models,
  onClose,
  onDeleted,
}: {
  pack: Pack;
  models: PackModel[];
  onClose(): void;
  onDeleted(): Promise<void>;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [first] = models;
  const many = models.length > 1;
  const usage = sceneUsage(
    pack,
    models.map((model) => model.id),
  );
  const versions = models.reduce((sum, model) => sum + model.revisions.length, 0);

  async function remove(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      // The store deletes one model per call; the pack is read again once at the end.
      for (const model of models) await window.catkit.deleteModel(pack.id, model.id);
      await onDeleted();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      await onDeleted();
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
          {many ? `Delete ${models.length} models?` : `Delete ${first!.name}?`}
        </AlertDialogTitle>
        <TriangleAlert size={20} className="ck-alert-icon" />
      </div>
      <div className="delete-models-what">
        <span className="delete-models-thumbs">
          {models.slice(0, 4).map((model) => (
            <ModelThumbnail key={model.id} packId={pack.id} model={model} />
          ))}
        </span>
        <AlertDialogDescription>
          {many ? "Their" : "Its"} <strong>{plural(versions, "version")}</strong>, briefs and
          reviews are deleted from {pack.name}.
          {many && (
            <span className="delete-models-names">
              {models.map((model) => model.name).join(", ")}
            </span>
          )}
        </AlertDialogDescription>
      </div>
      {usage.length > 0 && (
        <div className="delete-models-usage" role="note">
          <Layers3 size={16} />
          <p>
            {usage.map((item, index) => (
              <span key={item.sceneId}>
                {index > 0 && "; "}
                <strong>
                  Used {plural(item.count, "time").replace(/^1 time$/, "once")}
                </strong> in{" "}
                <strong>{item.sceneName}</strong>
              </span>
            ))}
            .{" "}
            {usage.reduce((sum, item) => sum + item.count, 0) === 1
              ? "That object is removed from the scene too."
              : `Those objects are removed from ${usage.length === 1 ? "the scene" : "those scenes"} too.`}
          </p>
        </div>
      )}
      <p className="delete-models-note">
        Backups made before now still have {many ? "them" : "it"}; earlier chat links to its files
        keep working.
      </p>
      {error && <p className="modal-error">{error}</p>}
      <div className="ck-dialog-actions">
        <button
          ref={cancel}
          type="button"
          className="secondary-button"
          onClick={onClose}
          disabled={busy}
        >
          Cancel
        </button>
        <button
          type="button"
          className="negative-button"
          onClick={() => void remove()}
          disabled={busy}
        >
          <Trash2 size={16} />
          {many ? `Delete ${models.length} models` : "Delete model"}
        </button>
      </div>
    </AlertDialog>
  );
}

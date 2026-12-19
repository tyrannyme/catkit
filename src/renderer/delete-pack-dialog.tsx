import { useRef, useState } from "react";
import type { PackSummary } from "@shared/pack.ts";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog.tsx";
import { FolderOpen, Trash2, TriangleAlert } from "@/icons.tsx";
import { conversations } from "./conversations.ts";
import { errorMessage } from "./endpoint-models.ts";

export function DeletePackDialog({
  pack,
  onClose,
  onDeleted,
}: {
  pack: PackSummary;
  onClose(): void;
  onDeleted(): Promise<void>;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string>();
  const [error, setError] = useState<string>();
  async function remove() {
    const active = conversations
      .statuses()
      .find(
        (status) =>
          status.packId === pack.id && (status.state === "running" || status.state === "approval"),
      );
    if (active)
      return setError(
        `Finish or stop the conversation “${active.title}” before deleting this pack.`,
      );
    setBusy(true);
    setError(undefined);
    try {
      const { file, warning } = await window.catkit.deletePack(pack.id, pack.name);
      setSaved(file);
      setError(warning);
      await onDeleted();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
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
        <AlertDialogTitle style={{ overflowWrap: "anywhere" }}>
          {saved ? `Deleted “${pack.name}”` : `Delete “${pack.name}”?`}
        </AlertDialogTitle>
        {!saved && <TriangleAlert size={20} className="ck-alert-icon" />}
      </div>
      <AlertDialogDescription>
        {saved ? (
          <>
            To bring the pack back, choose Pack → Restore from backup… and open{" "}
            <strong style={{ overflowWrap: "anywhere", userSelect: "text" }}>{saved}</strong>.
          </>
        ) : (
          <>
            CatKit will save a backup ZIP before removing this pack from the library. The backup
            includes all versions of its {pack.modelCount}{" "}
            {pack.modelCount === 1 ? "model" : "models"}, scenes, references and conversations.
          </>
        )}
      </AlertDialogDescription>
      {error && (
        <p className="modal-error" role="alert">
          {error}
        </p>
      )}
      <div className="ck-dialog-actions">
        <button className="secondary-button" ref={cancel} onClick={onClose} disabled={busy}>
          {saved ? "Done" : "Cancel"}
        </button>
        {saved ? (
          <button className="primary-button" onClick={() => void window.catkit.showDeletedBackup()}>
            <FolderOpen size={16} /> Show in folder
          </button>
        ) : (
          <button className="negative-button" onClick={() => void remove()} disabled={busy}>
            <Trash2 size={16} /> {busy ? "Backing up…" : "Delete pack"}
          </button>
        )}
      </div>
    </AlertDialog>
  );
}

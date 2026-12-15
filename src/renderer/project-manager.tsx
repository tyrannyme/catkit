import { backupHelp, restoreHelp } from "@shared/backup-help.ts";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Archive, Check, FolderOpen, Plus, Star, TriangleAlert, Upload, X } from "@/icons.tsx";
import type { Pack, PackSummary, UnreadablePack } from "@shared/pack.ts";
import { PackThumbnail } from "@/pack-thumbnail.tsx";
import "@/project-manager.css";

interface ProjectManagerProps {
  packs: PackSummary[];
  unreadable: UnreadablePack[];
  activeId: string | null;
  onSelect(id: string): void;
  onToggleFavorite(id: string, favorite: boolean): Promise<void>;
  onCreate(): void;
  /** Backs up the current project; resolves to where it was saved, or null if cancelled. */
  onBackup?: (() => Promise<string | null>) | undefined;
  onRestore(): Promise<Pack | null>;
  onClose(): void;
}

export function ProjectManager({
  packs,
  unreadable,
  activeId,
  onSelect,
  onToggleFavorite,
  onCreate,
  onBackup,
  onRestore,
  onClose,
}: ProjectManagerProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const skipFocusRestore = useRef(false);
  const [restoring, setRestoring] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current = packs.find((summary) => summary.id === activeId);

  async function backup(): Promise<void> {
    if (!onBackup) return;
    setBackingUp(true);
    setError(null);
    setSaved(null);
    try {
      const destination = await onBackup();
      if (destination) setSaved(destination);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBackingUp(false);
    }
  }

  async function toggleFavorite(summary: PackSummary): Promise<void> {
    setError(null);
    try {
      await onToggleFavorite(summary.id, !summary.favorite);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  async function restore(): Promise<void> {
    setRestoring(true);
    setError(null);
    try {
      const pack = await onRestore();
      if (pack) onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRestoring(false);
    }
  }

  useEffect(() => {
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    return () => {
      if (!skipFocusRestore.current) previousFocus?.focus();
    };
  }, []);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === "Escape") {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    if (!focusable?.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }

  return createPortal(
    <div
      className="project-manager-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="project-manager"
        role="dialog"
        aria-modal="true"
        aria-labelledby="project-manager-title"
        onKeyDown={handleKeyDown}
      >
        <header className="project-manager-header">
          <h2 id="project-manager-title">All packs</h2>
          <button
            ref={closeRef}
            type="button"
            className="project-manager-close"
            onClick={onClose}
            aria-label="Close all packs"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        <div className="project-manager-body">
          {unreadable.length > 0 && (
            <section className="project-manager-unreadable" aria-labelledby="unreadable-title">
              <h3 id="unreadable-title">
                <TriangleAlert size={16} aria-hidden="true" />
                {unreadable.length === 1
                  ? "1 pack can't be read"
                  : `${unreadable.length} packs can't be read`}
              </h3>
              <ul>
                {unreadable.map(({ id, error: { message, next } }) => (
                  <li key={id}>
                    {message} {next}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {packs.length ? (
            <div className="project-manager-grid">
              {packs.map((summary) => (
                <div key={summary.id} className="project-manager-item">
                  <button
                    type="button"
                    className={`project-manager-card${summary.id === activeId ? " is-active" : ""}`}
                    onClick={() => {
                      onSelect(summary.id);
                      onClose();
                    }}
                    aria-current={summary.id === activeId ? "true" : undefined}
                  >
                    <ProjectPreview summary={summary} />
                    <span className="project-manager-card-details">
                      <span className="project-manager-card-name" title={summary.name}>
                        {summary.name}
                      </span>
                      <span className="project-manager-card-meta">
                        {summary.modelCount} {summary.modelCount === 1 ? "model" : "models"}
                      </span>
                    </span>
                    {summary.id === activeId && (
                      <Check
                        className="project-manager-check"
                        size={16}
                        aria-label="Current project"
                      />
                    )}
                  </button>
                  <button
                    type="button"
                    className={`project-manager-favorite${summary.favorite ? " is-favorite" : ""}`}
                    onClick={() => void toggleFavorite(summary)}
                    aria-pressed={summary.favorite}
                    aria-label={`${summary.favorite ? "Unfavorite" : "Favorite"} ${summary.name}`}
                    title={summary.favorite ? "Remove from favorites" : "Add to favorites"}
                  >
                    <Star size={15} aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <div className="project-manager-empty">
              <FolderOpen size={26} strokeWidth={1.5} aria-hidden="true" />
              <p>No packs yet</p>
            </div>
          )}
        </div>

        <footer className="project-manager-footer">
          {error && (
            <p className="project-manager-error" role="alert">
              {error}
            </p>
          )}
          {saved && !error && (
            <p className="project-manager-busy" role="status" title={saved}>
              Backup saved to {saved}
            </p>
          )}
          {onBackup && current && (
            <button
              type="button"
              className="project-manager-restore"
              disabled={backingUp}
              aria-label={`Back up ${current.name}`}
              title={backupHelp}
              onClick={() => void backup()}
            >
              <Archive size={16} aria-hidden="true" />
              {backingUp ? "Backing up…" : "Back up project…"}
            </button>
          )}
          <button
            type="button"
            className="project-manager-restore"
            title={restoreHelp}
            disabled={restoring}
            onClick={() => void restore()}
          >
            <Upload size={16} aria-hidden="true" />
            {restoring ? "Restoring…" : "Restore backup…"}
          </button>
          <button
            type="button"
            className="project-manager-create"
            onClick={() => {
              skipFocusRestore.current = true;
              onClose();
              onCreate();
            }}
          >
            <Plus size={16} aria-hidden="true" />
            New project
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

function ProjectPreview({ summary }: { summary: PackSummary }) {
  return (
    <PackThumbnail
      packId={summary.id}
      version={summary.updatedAt}
      className="project-manager-preview"
      iconSize={30}
    />
  );
}

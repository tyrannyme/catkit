import { useEffect, useId, useRef, useState, type DragEvent } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { FileText, Plus, Trash2, X } from "@/icons.tsx";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog.tsx";
import { documentPagePath } from "@shared/documents.ts";
import type { PackDocument } from "@shared/pack.ts";
import { assetUrl } from "./asset-url.ts";
import { CaptureLightbox } from "./capture-preview.tsx";
import { importDocument } from "./document-import.ts";
import "./reference-section.css";
import "./document-section.css";

const pageLabel = (document: PackDocument) =>
  document.kind === "pdf"
    ? `PDF · ${document.pageCount} ${document.pageCount === 1 ? "page" : "pages"}`
    : "Markdown";

/** The pack's Markdown and PDF references, which the agent reads with `read_document`. */
export function DocumentSection({
  packId,
  documents,
  onChanged,
}: {
  packId: string;
  documents: PackDocument[];
  onChanged(): void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const headingId = useId();
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<PackDocument | null>(null);
  const busy = progress !== null;

  useEffect(() => {
    setError(null);
    setDragging(false);
  }, [packId]);

  async function addFiles(files: FileList): Promise<void> {
    if (busy) return;
    setError(null);
    let added = false;
    try {
      for (const file of Array.from(files)) {
        setProgress(`Adding ${file.name}…`);
        await importDocument(packId, file, (page, pageCount) =>
          setProgress(`Reading ${file.name}: page ${page} of ${pageCount}…`),
        );
        added = true;
      }
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setProgress(null);
      if (added) onChanged();
    }
  }

  const dragHasFiles = (event: DragEvent<HTMLElement>) =>
    Array.from(event.dataTransfer.types).includes("Files");

  return (
    <section
      className={`reference-section ${dragging ? "is-dragging" : ""}`}
      aria-labelledby={headingId}
      onDragEnter={(event) => {
        if (!dragHasFiles(event)) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragOver={(event) => {
        if (!dragHasFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false);
      }}
      onDrop={(event) => {
        if (!dragHasFiles(event)) return;
        event.preventDefault();
        setDragging(false);
        void addFiles(event.dataTransfer.files);
      }}
    >
      <div className="reference-section-heading">
        <h2 id={headingId}>Documents</h2>
        {documents.length > 0 && (
          <button
            className="reference-section-add-button"
            type="button"
            onClick={() => input.current?.click()}
            aria-label="Add documents"
            title="Add Markdown or PDF"
            disabled={busy}
          >
            <Plus size={17} aria-hidden="true" />
          </button>
        )}
      </div>
      <input
        ref={input}
        className="reference-section-file-input"
        type="file"
        accept=".md,.markdown,.pdf"
        multiple
        onChange={(event) => {
          if (event.currentTarget.files?.length) void addFiles(event.currentTarget.files);
          event.currentTarget.value = "";
        }}
      />
      {documents.length ? (
        <div className="reference-section-list">
          {documents.map((document) => (
            <DocumentRow
              key={document.id}
              packId={packId}
              document={document}
              onChanged={onChanged}
              onError={setError}
              onOpen={() => setViewing(document)}
            />
          ))}
        </div>
      ) : (
        <button
          type="button"
          className="reference-section-empty"
          onClick={() => input.current?.click()}
          disabled={busy}
        >
          <FileText size={19} aria-hidden="true" />
          <span>Add Markdown or PDF documents for the agent to read</span>
        </button>
      )}
      {progress && (
        <div className="reference-section-drop-hint" role="status">
          {progress}
        </div>
      )}
      {dragging && <div className="reference-section-drop-hint">Drop documents here</div>}
      {error && (
        <div className="reference-section-error" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss error">
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}
      {viewing?.kind === "pdf" && (
        <CaptureLightbox
          packId={packId}
          items={Array.from({ length: viewing.pageCount }, (_, index) => ({
            path: documentPagePath(viewing.id, index + 1),
            label: `${viewing.name}, page ${index + 1}`,
            note: viewing.note,
          }))}
          initialIndex={0}
          onClose={() => setViewing(null)}
        />
      )}
      {viewing?.kind === "markdown" && (
        <MarkdownViewer
          packId={packId}
          document={viewing}
          onClose={() => setViewing(null)}
          onError={setError}
        />
      )}
    </section>
  );
}

function DocumentRow({
  packId,
  document,
  onChanged,
  onError,
  onOpen,
}: {
  packId: string;
  document: PackDocument;
  onChanged(): void;
  onError(message: string): void;
  onOpen(): void;
}) {
  const [note, setNote] = useState(document.note);
  const [removing, setRemoving] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => setNote(document.note), [document.note, document.id]);

  async function saveNote(): Promise<void> {
    if (note === document.note) return;
    try {
      await window.catkit.updateDocument(packId, document.id, { note: note.trim() });
      onChanged();
    } catch (cause) {
      onError(errorMessage(cause));
    }
  }

  async function remove(): Promise<void> {
    setRemoving(false);
    try {
      await window.catkit.removeDocument(packId, document.id);
      onChanged();
    } catch (cause) {
      onError(errorMessage(cause));
    }
  }

  return (
    <>
      {/* The whole card opens the viewer, except its note and remove button. */}
      <div
        className="reference-section-item"
        onClick={(event) => {
          if ((event.target as Element).closest("input, .document-remove")) return;
          onOpen();
        }}
      >
        <button
          type="button"
          className="reference-section-image document-section-preview"
          draggable
          aria-label={`View ${document.name}`}
          title={`View ${document.name} · drag into chat to mention it`}
          onDragStart={(event) =>
            event.dataTransfer.setData("text/x-catkit-tag", `pack document: ${document.name}`)
          }
        >
          {document.kind === "pdf" ? (
            <img
              src={assetUrl(packId, documentPagePath(document.id, 1))}
              alt=""
              loading="lazy"
              decoding="async"
              draggable={false}
            />
          ) : (
            <FileText size={24} aria-hidden="true" />
          )}
        </button>
        <div className="reference-section-text">
          <div className="reference-section-name" title={document.name}>
            {document.name}
          </div>
          <div className="document-section-kind">{pageLabel(document)}</div>
          <input
            aria-label={`Notes for ${document.name}`}
            value={note}
            placeholder="What is it for?"
            onChange={(event) => setNote(event.target.value)}
            onBlur={() => void saveNote()}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
          />
        </div>
        <button
          type="button"
          className="reference-section-add-button document-remove"
          aria-label={`Remove ${document.name}`}
          title="Remove document"
          onClick={() => setRemoving(true)}
        >
          <Trash2 size={15} aria-hidden="true" />
        </button>
      </div>
      <AlertDialog open={removing} onOpenChange={setRemoving} initialFocus={cancel}>
        <AlertDialogTitle>Remove {document.name}?</AlertDialogTitle>
        <AlertDialogDescription>
          The agent can no longer read it, and its file is deleted from the pack.
        </AlertDialogDescription>
        <div className="ck-dialog-actions">
          <button
            ref={cancel}
            type="button"
            className="secondary-button"
            onClick={() => setRemoving(false)}
          >
            Cancel
          </button>
          <button type="button" className="negative-button" onClick={() => void remove()}>
            Remove
          </button>
        </div>
      </AlertDialog>
    </>
  );
}

function MarkdownViewer({
  packId,
  document,
  onClose,
  onError,
}: {
  packId: string;
  document: PackDocument;
  onClose(): void;
  onError(message: string): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState<string | null>(null);

  useEffect(() => {
    dialog.current?.showModal();
    let current = true;
    window.catkit
      .readDocumentPages(packId, document.id)
      .then((pages) => {
        if (current) setText(pages.join(""));
      })
      .catch((cause: unknown) => {
        if (!current) return;
        onError(errorMessage(cause));
        onClose();
      });
    return () => {
      current = false;
    };
  }, [packId, document.id]);

  return (
    <dialog
      ref={dialog}
      className="document-viewer"
      aria-label={document.name}
      onClose={onClose}
      onClick={(event) => event.stopPropagation()}
    >
      <header>
        <h2 title={document.name}>{document.name}</h2>
        <button type="button" onClick={() => dialog.current?.close()} aria-label="Close">
          <X size={16} aria-hidden="true" />
        </button>
      </header>
      <div className="document-viewer-body">
        {text === null ? (
          <p role="status">Opening…</p>
        ) : (
          <Markdown
            remarkPlugins={[remarkGfm]}
            components={{
              a: ({ href, children }) => (
                <a href={href} target="_blank" rel="noreferrer">
                  {children}
                </a>
              ),
            }}
          >
            {text}
          </Markdown>
        )}
      </div>
    </dialog>
  );
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

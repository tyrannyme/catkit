import { useEffect, useId, useRef, useState, type DragEvent } from "react";
import { ImagePlus, Plus, X } from "@/icons.tsx";
import type { ReferenceImage } from "@shared/pack.ts";
import { assetUrl } from "./asset-url.ts";
import { CaptureLightbox } from "./capture-preview.tsx";
import "./reference-section.css";

interface ReferenceSectionProps {
  packId: string;
  modelId?: string;
  references: ReferenceImage[];
  onChanged(): void;
}

export function ReferenceSection({
  packId,
  modelId,
  references,
  onChanged,
}: ReferenceSectionProps) {
  const input = useRef<HTMLInputElement>(null);
  const headingId = useId();
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<{ index: number; trigger: HTMLElement | null } | null>(
    null,
  );
  const title = modelId ? "Model references" : "Pack references";

  useEffect(() => {
    setError(null);
    setDragging(false);
  }, [packId, modelId]);

  async function addFiles(files: FileList | File[]): Promise<void> {
    const images = Array.from(files);
    if (!images.length || busy) return;
    setBusy(true);
    setError(null);
    let added = false;
    try {
      for (const file of images) {
        if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
          throw new Error("Use a PNG, JPEG, or WebP image.");
        }
        const base64 = await readBase64(file);
        if (modelId) {
          await window.catkit.addModelReference(packId, modelId, file.name, base64, file.type);
        } else {
          await window.catkit.addReference(packId, file.name, base64, file.type);
        }
        added = true;
      }
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
      if (added) onChanged();
    }
  }

  function dragHasFiles(event: DragEvent<HTMLElement>): boolean {
    return Array.from(event.dataTransfer.types).includes("Files");
  }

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
        <h2 id={headingId}>{title}</h2>
        {references.length > 0 && (
          <button
            className="reference-section-add-button"
            type="button"
            onClick={() => input.current?.click()}
            aria-label={`Add ${modelId ? "model" : "pack"} reference images`}
            title="Add images"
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
        accept="image/png,image/jpeg,image/webp"
        multiple
        onChange={(event) => {
          if (event.currentTarget.files?.length) void addFiles(event.currentTarget.files);
          event.currentTarget.value = "";
        }}
      />
      {references.length ? (
        <div className="reference-section-list">
          {references.map((reference) => (
            <ReferenceRow
              key={reference.id}
              packId={packId}
              modelId={modelId}
              reference={reference}
              onChanged={onChanged}
              onError={setError}
              onOpen={(trigger) => setViewing({ index: references.indexOf(reference), trigger })}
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
          <ImagePlus size={19} aria-hidden="true" />
          <span>{modelId ? "Add images for this model" : "Add images for the pack style"}</span>
        </button>
      )}
      {viewing && references[viewing.index] && (
        <CaptureLightbox
          packId={packId}
          items={references.map((reference) => ({
            path: reference.path,
            label: reference.name,
            note: reference.note,
          }))}
          initialIndex={viewing.index}
          noun="reference"
          onRemove={async (path) => {
            const reference = references.find((item) => item.path === path);
            if (!reference) return;
            await window.catkit.removeReference(packId, reference.id, modelId);
            setViewing(null);
            onChanged();
          }}
          onClose={() => {
            const trigger = viewing.trigger;
            setViewing(null);
            requestAnimationFrame(() => trigger?.focus());
          }}
        />
      )}
      {dragging && <div className="reference-section-drop-hint">Drop images here</div>}
      {error && (
        <div className="reference-section-error" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss error">
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}
    </section>
  );
}

function ReferenceRow({
  packId,
  modelId,
  reference,
  onChanged,
  onError,
  onOpen,
}: {
  packId: string;
  modelId: string | undefined;
  reference: ReferenceImage;
  onChanged(): void;
  onError(message: string): void;
  /** Opens the full-size viewer; `trigger` gets focus back when it closes. */
  onOpen(trigger: HTMLElement | null): void;
}) {
  const [note, setNote] = useState(reference.note);

  useEffect(() => setNote(reference.note), [reference.note, reference.id]);

  async function saveNote(): Promise<void> {
    if (note === reference.note) return;
    try {
      if (modelId) {
        await window.catkit.updateModelReference(packId, modelId, reference.id, {
          note: note.trim(),
        });
      } else {
        await window.catkit.updateReference(packId, reference.id, { note: note.trim() });
      }
      onChanged();
    } catch (cause) {
      onError(errorMessage(cause));
    }
  }

  return (
    // The whole card opens the viewer, except the note field; the image button is its keyboard stop.
    <div
      className="reference-section-item"
      onClick={(event) => {
        if ((event.target as Element).closest("input")) return;
        onOpen(event.currentTarget.querySelector<HTMLElement>(".reference-section-image"));
      }}
    >
      <button
        type="button"
        className="reference-section-image"
        draggable
        aria-label={`View ${reference.name}`}
        onDragStart={(event) =>
          event.dataTransfer.setData(
            "text/x-catkit-tag",
            `${modelId ? "model" : "pack"} reference: ${reference.name}`,
          )
        }
        title={`View ${reference.name} · drag into chat to mention it`}
      >
        <img
          src={assetUrl(packId, reference.path)}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => onError(`Could not read ${reference.name}.`)}
        />
      </button>
      <div className="reference-section-text">
        <div className="reference-section-name" title={reference.name}>
          {reference.name}
        </div>
        <input
          aria-label={`Notes for ${reference.name}`}
          value={note}
          placeholder="What should match?"
          onChange={(event) => setNote(event.target.value)}
          onBlur={() => void saveNote()}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
        />
      </div>
    </div>
  );
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("Could not read image."));
    reader.readAsDataURL(file);
  });
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

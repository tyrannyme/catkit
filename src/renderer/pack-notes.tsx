import { useState } from "react";
import { Check, NotebookPen, Pencil, Plus, Trash2 } from "@/icons.tsx";
import type { Pack } from "@shared/pack.ts";
import { maxPackNotes } from "@shared/pack-notes.ts";
import "./pack-notes.css";

type Draft = { id?: string; title: string; text: string };

export function PackNotes({ pack, onChanged }: { pack: Pack; onChanged(): void }) {
  const notes = pack.notes ?? [];
  const [draft, setDraft] = useState<Draft | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
  return (
    <section className="library-section pack-notes" aria-label="Pack notes">
      <div className="library-section-heading">
        <h2>
          <NotebookPen size={14} aria-hidden="true" /> Notes
        </h2>
        <button
          className="library-icon-button"
          type="button"
          title="Add note"
          aria-label="Add note"
          disabled={!!draft || busy || notes.length >= maxPackNotes}
          onClick={() => {
            setError(null);
            setDeleteId(null);
            setDraft({ title: "", text: "" });
          }}
        >
          <Plus size={14} />
        </button>
      </div>
      {!draft && !notes.length && (
        <p className="pack-note-empty">
          Research and guidance the agent keeps for this pack, such as references it found and
          techniques that worked. Every conversation sees them.
        </p>
      )}
      {!draft &&
        notes.map((note) => (
          <article className="pack-note" key={note.id}>
            <div className="pack-note-title">
              <strong>{note.title}</strong>
              <button
                className="library-icon-button"
                type="button"
                aria-label={`Edit ${note.title}`}
                onClick={() => {
                  setError(null);
                  setDeleteId(null);
                  setDraft({ id: note.id, title: note.title, text: note.text });
                }}
              >
                <Pencil size={13} />
              </button>
              <button
                className="library-icon-button"
                type="button"
                aria-label={`Remove ${note.title}`}
                onClick={() => setDeleteId(note.id)}
              >
                <Trash2 size={13} />
              </button>
            </div>
            <p>{note.text}</p>
            {deleteId === note.id && (
              <div className="pack-note-confirm">
                <span>Remove this note?</span>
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
                  onClick={() => void run(() => window.catkit.deleteNote(pack.id, note.id))}
                >
                  Remove
                </button>
              </div>
            )}
          </article>
        ))}
      {draft && (
        <form
          className="pack-note-editor"
          onSubmit={(event) => {
            event.preventDefault();
            void run(() =>
              window.catkit.saveNote(pack.id, { title: draft.title, text: draft.text }, draft.id),
            );
          }}
        >
          <input
            aria-label="Note title"
            autoFocus
            required
            maxLength={120}
            placeholder="Title"
            value={draft.title}
            onChange={(event) => setDraft({ ...draft, title: event.target.value })}
          />
          <textarea
            aria-label="Note"
            required
            maxLength={1200}
            rows={6}
            placeholder="What to remember, with its source…"
            value={draft.text}
            onChange={(event) => setDraft({ ...draft, text: event.target.value })}
          />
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
              <Check size={14} /> {busy ? "Saving…" : "Save note"}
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

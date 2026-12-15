import { useEffect, useRef, useState, type PointerEvent } from "react";
import { Circle, MoveUpRight, Square, Trash2, Type, Undo2, X } from "@/icons.tsx";
import {
  annotationColors,
  annotationProbePoints,
  annotationTargets,
  maxAnnotationText,
  type AnnotationColor,
  type AnnotationHit,
  type AnnotationMark,
  type AnnotationPoint,
  type AnnotationTool,
} from "@shared/annotations.ts";
import { drawAnnotations } from "./annotation-drawing.ts";
import { CitePopover } from "./cite-popover.tsx";
import type { ContextMenuPoint } from "./context-menu.tsx";
import "./annotation-layer.css";

const tools = [
  ["rect", "Rectangle", "R", Square],
  ["ellipse", "Circle", "C", Circle],
  ["arrow", "Arrow", "A", MoveUpRight],
  ["text", "Text", "T", Type],
] as const;

/**
 * Draws over a still of the viewport, so the marks keep matching what was
 * annotated even if the live view changes underneath.
 */
export function AnnotationLayer({
  image,
  marks,
  onChange,
  onClose,
  probe,
}: {
  /** Base64 PNG of the frozen view. */
  image: string;
  marks: AnnotationMark[];
  onChange(marks: AnnotationMark[]): void;
  onClose(): void;
  /** Null when the view has moved since it was frozen. */
  probe(points: AnnotationPoint[]): AnnotationHit[] | null;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [still, setStill] = useState<HTMLImageElement | null>(null);
  const [tool, setTool] = useState<AnnotationTool>("rect");
  const [color, setColor] = useState<AnnotationColor>("red");
  const [draft, setDraft] = useState<AnnotationMark | null>(null);
  const [note, setNote] = useState<{ at: AnnotationPoint; text: string } | null>(null);
  // The mark just drawn, waiting for its message.
  const [describing, setDescribing] = useState<{ id: string; point: ContextMenuPoint } | null>(
    null,
  );

  useEffect(() => {
    const next = new Image();
    next.onload = () => setStill(next);
    next.src = `data:image/png;base64,${image}`;
    layer.current?.focus();
  }, [image]);

  useEffect(() => {
    const target = canvas.current;
    const context = target?.getContext("2d");
    if (!target || !context || !still) return;
    if (target.width !== still.naturalWidth) target.width = still.naturalWidth;
    if (target.height !== still.naturalHeight) target.height = still.naturalHeight;
    context.drawImage(still, 0, 0);
    drawAnnotations(
      context,
      draft ? [...marks, draft] : marks,
      still.naturalWidth,
      still.naturalHeight,
    );
  }, [still, marks, draft]);

  function pointAt(event: PointerEvent): AnnotationPoint {
    const rect = canvas.current!.getBoundingClientRect();
    return [
      Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
      Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
    ];
  }

  function add(mark: AnnotationMark): void {
    const hits = probe(annotationProbePoints(mark));
    const targets = hits ? annotationTargets(hits) : [];
    onChange([...marks, targets.length ? { ...mark, targets } : mark]);
  }

  function commitNote(): void {
    if (note?.text.trim())
      add({
        id: crypto.randomUUID(),
        tool: "text",
        color,
        from: note.at,
        to: note.at,
        text: note.text.trim(),
      });
    setNote(null);
  }

  function pointerDown(event: PointerEvent<HTMLCanvasElement>): void {
    if (event.button !== 0) return;
    event.preventDefault();
    const at = pointAt(event);
    if (tool === "text") {
      commitNote();
      setNote({ at, text: "" });
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    setDraft({ id: crypto.randomUUID(), tool, color, from: at, to: at });
  }

  function pointerMove(event: PointerEvent<HTMLCanvasElement>): void {
    if (!draft) return;
    let to = pointAt(event);
    if (event.shiftKey && draft.tool !== "arrow") {
      // Square boxes and round circles, measured in screen pixels.
      const rect = canvas.current!.getBoundingClientRect();
      const width = (to[0] - draft.from[0]) * rect.width;
      const height = (to[1] - draft.from[1]) * rect.height;
      const side = Math.max(Math.abs(width), Math.abs(height));
      to = [
        draft.from[0] + (Math.sign(width) * side) / rect.width,
        draft.from[1] + (Math.sign(height) * side) / rect.height,
      ];
    }
    setDraft({ ...draft, to });
  }

  function pointerUp(event: PointerEvent<HTMLCanvasElement>): void {
    if (!draft) return;
    const rect = canvas.current!.getBoundingClientRect();
    const size = Math.hypot(
      (draft.to[0] - draft.from[0]) * rect.width,
      (draft.to[1] - draft.from[1]) * rect.height,
    );
    if (size > 6) {
      add(draft);
      setDescribing({ id: draft.id, point: { x: event.clientX, y: event.clientY + 6 } });
    }
    setDraft(null);
  }

  function describe(id: string, text: string): void {
    if (text.trim())
      onChange(marks.map((mark) => (mark.id === id ? { ...mark, text: text.trim() } : mark)));
    setDescribing(null);
    layer.current?.focus();
  }

  return (
    <div
      ref={layer}
      className="annotation-layer"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (note || describing) return;
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
          event.preventDefault();
          onChange(marks.slice(0, -1));
          return;
        }
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        const shortcut = tools.find(([, , key]) => key === event.key.toUpperCase());
        if (shortcut) setTool(shortcut[0]);
        else if (event.key === "Escape") setDraft(null);
      }}
    >
      <canvas
        ref={canvas}
        className={`annotation-canvas annotation-${tool}`}
        aria-label="Annotated view"
        onPointerDown={pointerDown}
        // Keep focus in an open note, so clicking elsewhere starts the next one.
        onMouseDown={(event) => event.preventDefault()}
        onPointerMove={pointerMove}
        onPointerUp={pointerUp}
        onPointerCancel={() => setDraft(null)}
      />
      {note && (
        <input
          className="annotation-note"
          aria-label="Note text"
          autoFocus
          maxLength={maxAnnotationText}
          placeholder="Type a note…"
          value={note.text}
          style={{
            left: `${note.at[0] * 100}%`,
            top: `${note.at[1] * 100}%`,
            color: annotationColors[color],
          }}
          onChange={(event) => setNote({ ...note, text: event.target.value })}
          onBlur={commitNote}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commitNote();
              layer.current?.focus();
            } else if (event.key === "Escape") {
              event.preventDefault();
              setNote(null);
              layer.current?.focus();
            }
          }}
        />
      )}
      {describing && (
        <CitePopover
          point={describing.point}
          label="Describe this mark"
          placeholder="What should change here?"
          maxLength={maxAnnotationText}
          cancelLabel="Skip"
          onSave={(text) => describe(describing.id, text)}
          onCancel={() => describe(describing.id, "")}
        />
      )}
      <div className="viewport-tools annotation-tools" role="toolbar" aria-label="Annotation tools">
        {tools.map(([value, label, key, Icon]) => (
          <button
            key={value}
            type="button"
            aria-label={label}
            title={`${label} (${key})${value === "rect" || value === "ellipse" ? " · Shift for square" : ""}`}
            aria-pressed={tool === value}
            onClick={() => setTool(value)}
          >
            <Icon size={16} />
          </button>
        ))}
        <div className="viewport-tool-divider" />
        {(Object.keys(annotationColors) as AnnotationColor[]).map((value) => (
          <button
            key={value}
            type="button"
            className="annotation-swatch"
            aria-label={`${value[0]!.toUpperCase()}${value.slice(1)}`}
            title={`${value[0]!.toUpperCase()}${value.slice(1)}`}
            aria-pressed={color === value}
            onClick={() => setColor(value)}
          >
            <span style={{ background: annotationColors[value] }} />
          </button>
        ))}
        <div className="viewport-tool-divider" />
        <button
          type="button"
          aria-label="Undo mark"
          title="Undo mark (Ctrl Z)"
          disabled={!marks.length}
          onClick={() => onChange(marks.slice(0, -1))}
        >
          <Undo2 size={16} />
        </button>
        <button
          type="button"
          aria-label="Clear marks"
          title="Clear marks"
          disabled={!marks.length}
          onClick={() => onChange([])}
        >
          <Trash2 size={16} />
        </button>
        <button
          type="button"
          aria-label="Discard annotation"
          title="Discard annotation and return to the live view"
          onClick={onClose}
        >
          <X size={16} />
        </button>
      </div>
      <div className="annotation-hint" role="status">
        {marks.length
          ? `${marks.length} ${marks.length === 1 ? "mark" : "marks"} · your next chat message attaches this view`
          : "Draw on the view and say what should change at each mark"}
      </div>
    </div>
  );
}

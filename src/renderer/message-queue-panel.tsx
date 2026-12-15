import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import {
  Bookmark,
  ChevronDown,
  ChevronUp,
  CornerUpRight,
  GripVertical,
  Image as ImageIcon,
  ListEnd,
  ListOrdered,
  MessageSquareQuote,
  PenLine,
  Pencil,
  Play,
  X,
} from "@/icons.tsx";
import type { MessageQueue, QueueAction, QueueList, QueuedMessage } from "./message-queue.ts";
import { citationSummary } from "./citations.ts";
import "./message-queue.css";

const dragType = "application/x-catkit-queue";

/** Queue rows are reordered by drag; the composer's own drop targets ignore them. */
export function isQueueDrag(event: DragEvent): boolean {
  return Array.from(event.dataTransfer.types).includes(dragType);
}

type QueuePanelProps = {
  queue: MessageQueue;
  dispatch(action: QueueAction): void;
  /** Why the next message is waiting, if it is. */
  status: string | null;
  canResume: boolean;
  onResume(): void;
  canSteer: boolean;
  steeringId: string | null;
  onSteer(item: QueuedMessage): void;
  steerShortcut: string;
  editingId: string | null;
  onEditingChange(id: string | null): void;
};

/** The queued and stashed messages, docked on the composer's top edge. */
export function MessageQueuePanel(props: QueuePanelProps) {
  const { queue } = props;
  const [view, setView] = useState<QueueList>("queued");
  const [collapsed, setCollapsed] = useState(false);
  // Show whichever list has messages when the chosen one empties.
  const shown: QueueList = queue[view].length ? view : view === "queued" ? "stash" : "queued";
  const other: QueueList = shown === "queued" ? "stash" : "queued";
  const items = queue[shown];
  if (!items.length) return null;
  return (
    <div className="queue-dock">
      <section
        className="queue-panel"
        aria-label={shown === "queued" ? "Queued messages" : "Stashed messages"}
      >
        <header className="queue-header">
          {shown === "queued" ? (
            <ListOrdered size={14} aria-hidden="true" />
          ) : (
            <Bookmark size={13} aria-hidden="true" />
          )}
          <span className="queue-title">{shown === "queued" ? "Queued" : "Stash"}</span>
          {shown === "queued" && props.status && !props.canResume && (
            <span className="queue-status" role="status">
              {props.status}
            </span>
          )}
          {shown === "queued" && props.canResume && (
            <button
              type="button"
              className="queue-resume"
              title={`${props.status ?? "Held"}. Resume sending queued messages.`}
              onClick={props.onResume}
            >
              <Play size={12} aria-hidden="true" /> Resume
            </button>
          )}
          <span className="queue-count">{items.length}</span>
          <button
            type="button"
            className="queue-icon"
            aria-expanded={!collapsed}
            aria-label={collapsed ? "Show messages" : "Hide messages"}
            title={collapsed ? "Show messages" : "Hide messages"}
            onClick={() => setCollapsed((value) => !value)}
          >
            {collapsed ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
        </header>
        {!collapsed && <QueueRows {...props} list={shown} items={items} key={shown} />}
      </section>
      {queue[other].length > 0 && (
        <button
          type="button"
          className="queue-tab"
          title={other === "stash" ? "Show stashed messages" : "Show queued messages"}
          aria-label={`${other === "stash" ? "Stash" : "Queued"}, ${queue[other].length}`}
          onClick={() => {
            setView(other);
            setCollapsed(false);
          }}
        >
          {other === "stash" ? (
            <Bookmark size={13} aria-hidden="true" />
          ) : (
            <ListOrdered size={13} aria-hidden="true" />
          )}
          <span className="queue-tab-label">{other === "stash" ? "Stash" : "Queued"}</span>
          <span className="queue-count">{queue[other].length}</span>
        </button>
      )}
    </div>
  );
}

function QueueRows({
  list,
  items,
  dispatch,
  canSteer,
  steeringId,
  onSteer,
  steerShortcut,
  editingId,
  onEditingChange,
}: QueuePanelProps & { list: QueueList; items: QueuedMessage[] }) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [focusHandle, setFocusHandle] = useState<string | null>(null);
  const listRef = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (!focusHandle) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-queue-handle="${CSS.escape(focusHandle)}"]`)
      ?.focus();
    setFocusHandle(null);
  }, [focusHandle, items]);

  const move = (id: string, index: number) => {
    dispatch({ type: "move", id, index });
    setFocusHandle(id);
  };
  const onHandleKey = (event: KeyboardEvent, index: number, id: string) => {
    if (event.key === "ArrowUp" && index > 0) move(id, index - 1);
    else if (event.key === "ArrowDown" && index < items.length - 1) move(id, index + 1);
    else if (event.key === "Home") move(id, 0);
    else if (event.key === "End") move(id, items.length - 1);
    else return;
    event.preventDefault();
  };
  const stop = (event: DragEvent) => {
    if (!isQueueDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <ol
      className="queue-list"
      ref={listRef}
      onDragEnter={stop}
      onDragLeave={stop}
      onDragOver={(event) => {
        stop(event);
        if (!isQueueDrag(event)) return;
        const rows = Array.from(
          event.currentTarget.querySelectorAll<HTMLElement>("[data-queue-row]"),
        );
        const index = rows.findIndex((row) => {
          const box = row.getBoundingClientRect();
          return event.clientY < box.top + box.height / 2;
        });
        setDropIndex(index < 0 ? rows.length : index);
      }}
      onDrop={(event) => {
        stop(event);
        const id = event.dataTransfer.getData(dragType);
        const from = items.findIndex((item) => item.id === id);
        if (from >= 0 && dropIndex !== null)
          dispatch({ type: "move", id, index: dropIndex > from ? dropIndex - 1 : dropIndex });
        setDragging(null);
        setDropIndex(null);
      }}
    >
      {items.map((item, index) => (
        <li
          key={item.id}
          data-queue-row
          className={[
            "queue-row",
            dragging === item.id && "queue-row-dragging",
            dropIndex === index && dragging && "queue-drop-before",
            dropIndex === items.length &&
              index === items.length - 1 &&
              dragging &&
              "queue-drop-after",
          ]
            .filter(Boolean)
            .join(" ")}
        >
          <button
            type="button"
            className="queue-handle"
            draggable
            data-queue-handle={item.id}
            aria-label={`Reorder message ${index + 1} of ${items.length}. Use the arrow keys to move it.`}
            title="Drag or use the arrow keys to reorder"
            onKeyDown={(event) => onHandleKey(event, index, item.id)}
            onDragStart={(event) => {
              event.dataTransfer.setData(dragType, item.id);
              event.dataTransfer.effectAllowed = "move";
              const row = event.currentTarget.closest("li");
              if (row) event.dataTransfer.setDragImage(row, 12, 12);
              setDragging(item.id);
            }}
            onDragEnd={() => {
              setDragging(null);
              setDropIndex(null);
            }}
          >
            <GripVertical size={13} />
          </button>
          {editingId === item.id ? (
            <QueueEditor
              item={item}
              onSave={(text) => {
                dispatch({ type: "edit", id: item.id, text });
                onEditingChange(null);
              }}
              onCancel={() => onEditingChange(null)}
            />
          ) : (
            <>
              <span className="queue-text" title={item.text}>
                {item.annotation && (
                  <span
                    className="queue-attachment"
                    title={`Annotated view · ${item.annotation.marks} ${item.annotation.marks === 1 ? "mark" : "marks"}`}
                  >
                    <PenLine size={12} aria-label="Annotated view attached" />
                  </span>
                )}
                {item.images?.length ? (
                  <span
                    className="queue-attachment"
                    title={`${item.images.length} pasted ${item.images.length === 1 ? "image" : "images"}`}
                  >
                    <ImageIcon size={12} aria-label="Pasted images attached" />
                  </span>
                ) : null}
                {item.citations?.length ? (
                  <span
                    className="queue-attachment"
                    title={item.citations.map(citationSummary).join("\n")}
                  >
                    <MessageSquareQuote
                      size={12}
                      aria-label={`${item.citations.length} ${item.citations.length === 1 ? "citation" : "citations"} attached`}
                    />
                  </span>
                ) : null}
                {item.text ||
                  item.citations?.map(citationSummary).join(" · ") ||
                  "Make the changes marked in this view."}
              </span>
              {item.sending && (
                <span
                  className="queue-sending"
                  title="Sent: it leaves the queue once the agent has it."
                >
                  Sending…
                </span>
              )}
              {item.maybeSent && (
                <span
                  className="queue-maybe-sent"
                  title="CatKit closed while this was sending. The agent may already have it: check the chat before you resume, or remove it."
                >
                  may already have been sent
                </span>
              )}
              <button
                type="button"
                className="queue-icon"
                aria-label="Edit message"
                title="Edit"
                // Already sent: an edit would change text the agent has.
                disabled={item.sending}
                onClick={() => onEditingChange(item.id)}
              >
                <Pencil size={13} />
              </button>
              {list === "queued" ? (
                <>
                  <button
                    type="button"
                    className="queue-icon"
                    aria-label="Stash message"
                    title="Stash: keep it without sending"
                    disabled={item.sending}
                    onClick={() => dispatch({ type: "transfer", id: item.id, to: "stash" })}
                  >
                    <Bookmark size={13} />
                  </button>
                  {canSteer && (
                    <button
                      type="button"
                      className="queue-action"
                      // Already sent, so steering would deliver it twice.
                      disabled={steeringId !== null || item.sending}
                      aria-label="Steer"
                      title={`Steer: send into the running turn now. The agent reads it at its next step, and running tool calls such as a Blender build are asked to stop early; once the reply has started, it waits for the next step. ${steerShortcut} in the composer steers directly.`}
                      onClick={() => onSteer(item)}
                    >
                      <CornerUpRight size={13} aria-hidden="true" />
                      <span className="queue-action-label">
                        {steeringId === item.id ? "Steering…" : "Steer"}
                      </span>
                    </button>
                  )}
                </>
              ) : (
                <button
                  type="button"
                  className="queue-action"
                  aria-label="Queue"
                  title="Queue: move to the end of the queue"
                  onClick={() => dispatch({ type: "transfer", id: item.id, to: "queued" })}
                >
                  <ListEnd size={13} aria-hidden="true" />
                  <span className="queue-action-label">Queue</span>
                </button>
              )}
              <button
                type="button"
                className="queue-icon"
                aria-label="Remove message"
                title="Remove"
                onClick={() => dispatch({ type: "remove", id: item.id })}
              >
                <X size={14} />
              </button>
            </>
          )}
        </li>
      ))}
    </ol>
  );
}

function QueueEditor({
  item,
  onSave,
  onCancel,
}: {
  item: QueuedMessage;
  onSave(text: string): void;
  onCancel(): void;
}) {
  const [text, setText] = useState(item.text);
  // Citations stay attached however the text is edited, so they alone are enough.
  const canSave = Boolean(
    text.trim() || item.annotation || item.citations?.length || item.images?.length,
  );
  return (
    <form
      className="queue-editor"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave) onSave(text.trim());
      }}
    >
      <textarea
        aria-label="Edit queued message"
        title="Enter to save · Escape to cancel"
        value={text}
        rows={1}
        autoFocus
        onFocus={(event) => event.currentTarget.setSelectionRange(text.length, text.length)}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          } else if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            if (canSave) onSave(text.trim());
          }
        }}
      />
      <div className="queue-editor-actions">
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="queue-editor-save" disabled={!canSave}>
          Save
        </button>
      </div>
    </form>
  );
}

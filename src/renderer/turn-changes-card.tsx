import { memo, useState } from "react";
import type { ChatThread } from "@shared/chat-threads.ts";
import { formatUsd } from "@shared/model-pricing.ts";
import type { Pack, PackModel } from "@shared/pack.ts";
import {
  turnSpend,
  versionText,
  type TurnChange,
  type TurnSkip,
  type TurnSummary,
} from "@shared/turn-changes.ts";
import { FileText, Layers, LoaderCircle, Redo2, TriangleAlert, Undo2 } from "@/icons.tsx";
import { ModelThumbnail } from "./model-thumbnail.tsx";
import { useOpenModel } from "./open-model.ts";
import "./turn-changes-card.css";

const shownRows = 6;
const statusLabel: Record<PackModel["status"], string> = {
  planned: "Planned",
  "in-progress": "In progress",
  ready: "Ready",
};

/**
 * What one agent turn changed, under its reply: each model as its thumbnail with its
 * version and status, each scene with what moved, the turn's spend, and Undo turn.
 * After an undo the card says what went back and offers Redo. Memoized: the chat
 * renders every card again on each streamed frame otherwise.
 */
export const TurnChangesCard = memo(function TurnChangesCard({
  summary,
  pack,
  usage,
  working,
  restore,
}: {
  summary: TurnSummary;
  pack: Pack;
  usage: ChatThread["usageByTurn"];
  /** The conversation is running a turn, so its earlier ones can't be undone yet. */
  working: boolean;
  restore: (
    turnId: string,
    direction: "undo" | "redo",
  ) => Promise<{ applied: string[]; skipped: TurnSkip[] }>;
}) {
  const { changes, undone, skipped } = summary;
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!changes.length) return null;
  const spend = turnSpend(summary.id, usage);
  const rows = all ? changes : changes.slice(0, shownRows);
  const direction = undone ? "redo" : "undo";
  const title = undone
    ? "Turn undone"
    : `Changed ${changes.length} ${changes.length === 1 ? "item" : "items"}`;

  async function run(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const result = await restore(summary.id, direction);
      // Nothing could be put back: the turn stays as it was, and this says why.
      if (!result.applied.length)
        setError(
          `Nothing to ${direction}: ${result.skipped.map((item) => `${item.name} (${item.reason})`).join(", ")}.`,
        );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : `Could not ${direction} the turn.`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={`turn-changes${undone ? " undone" : ""}`} aria-label="Changes in this turn">
      <header className="turn-changes-header">
        <span className="turn-changes-title">{title}</span>
        {spend && (
          <span
            className="turn-changes-spend"
            title={spend.estimate ? "Plan-billed: the same use at API prices" : "This turn's spend"}
          >
            {spend.estimate ? "≈ " : ""}
            {formatUsd(spend.usd)}
          </span>
        )}
        <button
          type="button"
          className="small-button"
          disabled={busy || working}
          title={
            working
              ? "The conversation is working. Wait for its turn to end."
              : undone
                ? "Put this turn's changes back"
                : "Put everything this turn changed back as it was"
          }
          onClick={() => void run()}
        >
          {busy ? (
            <LoaderCircle size={14} className="spin" />
          ) : undone ? (
            <Redo2 size={14} />
          ) : (
            <Undo2 size={14} />
          )}
          {undone ? "Redo turn" : "Undo turn"}
        </button>
      </header>
      <ul className="turn-changes-list">
        {rows.map((change) => (
          <ChangeRow key={change.key} change={change} pack={pack} />
        ))}
      </ul>
      {changes.length > shownRows && (
        <button type="button" className="turn-changes-more" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${changes.length}`}
        </button>
      )}
      {skipped.length > 0 && (
        <p className="turn-changes-skipped">
          <TriangleAlert size={14} aria-hidden="true" />
          <span>
            Left as {skipped.length === 1 ? "it is" : "they are"}:{" "}
            {skipped.map((item) => `${item.name} (${item.reason})`).join(", ")}
          </span>
        </p>
      )}
      {error && (
        <p className="turn-changes-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
});

function ChangeRow({ change, pack }: { change: TurnChange; pack: Pack }) {
  const openModel = useOpenModel();
  if (change.kind !== "model")
    return (
      <li className="turn-change">
        <span className="turn-change-icon" aria-hidden="true">
          {change.kind === "scene" ? <Layers size={16} /> : <FileText size={16} />}
        </span>
        <span className="turn-change-name">
          {change.kind === "scene" ? `Scene ${change.name}` : change.name}
        </span>
        <span className="turn-change-detail">
          {change.kind === "scene" && change.added ? `New · ${change.detail}` : change.detail}
        </span>
      </li>
    );
  const inPack = pack.models.some((item) => item.id === change.modelId);
  // The thumbnail draws the revision the turn left selected, even after an undo took
  // the model out of the pack.
  const model =
    change.path &&
    ({
      revisions: [{ id: "turn", path: change.path }],
      selectedRevisionId: "turn",
    } as unknown as PackModel);
  const detail = [
    change.added ? "New" : null,
    change.versions && !change.added ? versionText(change.versions) : null,
    ...change.fields,
  ]
    .filter(Boolean)
    .join(" · ");
  const content = (
    <>
      {model ? (
        <ModelThumbnail packId={pack.id} model={model} />
      ) : (
        <span className="turn-change-icon" />
      )}
      <span className="turn-change-name" title={change.name}>
        {change.name}
      </span>
      {detail && (
        <span className="turn-change-detail" title={detail}>
          {detail}
        </span>
      )}
      {change.status && (
        <span className="turn-change-status">
          {!change.added && "→ "}
          <i className={`status-dot ${change.status[1]}`} aria-hidden="true" />
          {statusLabel[change.status[1]]}
        </span>
      )}
    </>
  );
  return (
    <li className="turn-change">
      {openModel && inPack ? (
        <button
          type="button"
          className="turn-change-open"
          title={`Open ${change.name}`}
          onClick={() => openModel(change.modelId)}
        >
          {content}
        </button>
      ) : (
        content
      )}
    </li>
  );
}

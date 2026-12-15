import { useRef, useState, type KeyboardEvent } from "react";
import { Check, CircleAlert, Sparkles, Upload, UserRoundSearch } from "@/icons.tsx";
import type { PackModel } from "@shared/pack.ts";
import { polyHavenSummary } from "@shared/polyhaven.ts";
import { tripoProvenanceSummary } from "@shared/tripo.ts";
import { ModelThumbnail } from "./model-thumbnail.tsx";
import { reviewHistory, revisionVerdicts, type Verdict } from "./model-history.ts";
import "./model-overview.css";

/** The newest versions shown before "earlier"; older ones stay one click away. */
const shownVersions = 12;
const verdictLabel: Record<Verdict, string> = { ready: "approved", revise: "needs changes" };

/**
 * The model's versions as a filmstrip of thumbnails, newest last, each with its
 * review verdict as a dot. Choosing a frame selects that version.
 */
export function RevisionStrip({
  packId,
  model,
  onSelect,
  onImport,
  onGenerate,
}: {
  packId: string;
  model: PackModel;
  onSelect(revisionId: string): void;
  onImport(): void;
  onGenerate(): void;
}) {
  const [showAll, setShowAll] = useState(false);
  const frames = useRef<Array<HTMLButtonElement | null>>([]);
  const verdicts = revisionVerdicts(model);
  const revisions = model.revisions;
  const selectedIndex = revisions.findIndex((item) => item.id === model.selectedRevisionId);
  const hidden = showAll ? 0 : Math.max(0, revisions.length - shownVersions);
  // The selected version always shows, even when it is an old one.
  const firstShown = selectedIndex >= 0 ? Math.min(hidden, selectedIndex) : hidden;
  const selected = revisions[selectedIndex];

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (step === undefined || selectedIndex < 0) return;
    event.preventDefault();
    const next = Math.min(revisions.length - 1, Math.max(firstShown, selectedIndex + step));
    if (next === selectedIndex) return;
    onSelect(revisions[next]!.id);
    frames.current[next]?.focus();
  }

  return (
    <div className="revision-strip">
      <div className="revision-strip-head">
        <span id={`versions-${model.id}`}>Versions</span>
        <small>{revisions.length}</small>
        <button
          type="button"
          className="revision-import"
          title="Add a GLB, FBX or VOX file as a new version of this model"
          onClick={onImport}
        >
          <Upload size={13} aria-hidden="true" />
          {revisions.length ? "Import version" : "Import file"}
        </button>
      </div>
      <button
        type="button"
        className="revision-generate"
        title="Generate a new version of this model with Tripo (paid)"
        onClick={onGenerate}
      >
        <Sparkles size={14} aria-hidden="true" />
        Generate with Tripo…
      </button>
      {revisions.length ? (
        <>
          <div
            className="revision-frames"
            role="radiogroup"
            aria-labelledby={`versions-${model.id}`}
            onKeyDown={onKeyDown}
          >
            {firstShown > 0 && (
              <button
                type="button"
                className="revision-earlier"
                onClick={() => setShowAll(true)}
                title={`Show ${firstShown} earlier ${firstShown === 1 ? "version" : "versions"}`}
              >
                +{firstShown}
              </button>
            )}
            {revisions.map((revision, index) => {
              if (index < firstShown) return null;
              const verdict = verdicts.get(revision.id);
              const checked = index === selectedIndex;
              const note = revision.note || revision.source;
              return (
                <button
                  key={revision.id}
                  ref={(element) => {
                    frames.current[index] = element;
                  }}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  tabIndex={checked || (selectedIndex < 0 && index === firstShown) ? 0 : -1}
                  aria-label={`Version ${index + 1}: ${note}${verdict ? `, ${verdictLabel[verdict]}` : ""}`}
                  title={`v${index + 1} · ${note}${verdict ? ` · ${verdictLabel[verdict]}` : ""}`}
                  className="revision-frame"
                  onClick={() => onSelect(revision.id)}
                >
                  <ModelThumbnail
                    packId={packId}
                    model={{ ...model, selectedRevisionId: revision.id }}
                  />
                  <span className="revision-number">{index + 1}</span>
                  {verdict && <i className={`revision-verdict ${verdict}`} aria-hidden="true" />}
                </button>
              );
            })}
          </div>
          {selected && (
            <p className="revision-note">
              <b>v{selectedIndex + 1}</b> {selected.note || selected.source}
            </p>
          )}
          {selected?.polyhaven?.length ? (
            <p className="revision-note revision-provenance">
              {polyHavenSummary(selected.polyhaven)}
            </p>
          ) : null}
          {selected?.tripo && (
            <p
              className="revision-note revision-provenance"
              title={`Tripo task ${selected.tripo.taskId}`}
            >
              {tripoProvenanceSummary(selected.tripo)}
            </p>
          )}
        </>
      ) : (
        <p className="context-field-hint">
          No 3D file yet. Ask CatKit to model it, generate one with Tripo, or import a GLB, FBX or
          VOX.
        </p>
      )}
    </div>
  );
}

const date = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

/** The reviewer's latest verdict on the model, its findings, and the reviews before it. */
export function ReviewSummary({ model }: { model: PackModel }) {
  const history = reviewHistory(model);
  const [latest, ...earlier] = history;
  if (!latest) return null;
  const selectedIndex = model.revisions.findIndex((item) => item.id === model.selectedRevisionId);
  const selectedReviewed = history.some(
    (entry) => entry.review.revisionId === model.selectedRevisionId,
  );
  const { review, version } = latest;
  return (
    <section className={`review-summary ${review.verdict}`} aria-label="Latest review">
      <header>
        <span className={`review-summary-verdict ${review.verdict}`}>
          {review.verdict === "ready" ? (
            <Check size={12} strokeWidth={3} aria-hidden="true" />
          ) : (
            <CircleAlert size={12} aria-hidden="true" />
          )}
          {review.verdict === "ready" ? "Approved" : "Needs changes"}
        </span>
        {version !== null && <b>v{version}</b>}
        <span className="review-summary-meta">
          <UserRoundSearch size={12} aria-hidden="true" />
          {review.reviewer} · {date(review.at)}
          {review.mode === "blockout" ? " · blockout" : ""}
        </span>
      </header>
      {review.defects.length > 0 && (
        <ul>
          {review.defects.map((defect, index) => (
            <li key={index}>{defect}</li>
          ))}
        </ul>
      )}
      {!selectedReviewed && selectedIndex >= 0 && (
        <p className="review-summary-note">v{selectedIndex + 1} has no review yet.</p>
      )}
      {earlier.length > 0 && (
        <details>
          <summary>
            {earlier.length} earlier {earlier.length === 1 ? "review" : "reviews"}
          </summary>
          <ul className="review-summary-history">
            {earlier.map((entry, index) => (
              <li key={index}>
                <i className={`revision-verdict ${entry.review.verdict}`} aria-hidden="true" />
                <b>{entry.version === null ? "Removed version" : `v${entry.version}`}</b>{" "}
                {verdictLabel[entry.review.verdict]}
                {entry.review.defects[0] ? `: ${entry.review.defects[0]}` : ""}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

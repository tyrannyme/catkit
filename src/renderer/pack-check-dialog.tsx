import { useEffect, useRef, useState } from "react";
import { CircleAlert, CircleCheck, CircleX, Play, X } from "@/icons.tsx";
import type { Pack, PackModel } from "@shared/pack.ts";
import { describeCollision } from "@shared/collision.ts";
import { describePivot } from "@shared/model-review.ts";
import { GODOT_VERSION, type PackCheckReport, type PieceCheck } from "@shared/pack-check.ts";
import { Modal } from "./modal.tsx";
import { ModelThumbnail } from "./model-thumbnail.tsx";
import { groupIssues } from "./issue-groups.ts";
import { readPack } from "./pack-read.ts";
import "./pack-check-dialog.css";

type Props = {
  packId: string;
  packName: string;
  onClose(): void;
};

const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

const cm = (metres: number | null) => (metres === null ? "—" : (metres * 100).toFixed(1));
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

function StatusIcon({ status }: { status: PieceCheck["status"] }) {
  if (status === "pass") return <CircleCheck size={15} aria-label="Pass" />;
  if (status === "warn") return <CircleAlert size={15} aria-label="Warning" />;
  return <CircleX size={15} aria-label="Fail" />;
}

type PieceIssue = { piece: PieceCheck; text: string };

export function PackCheckDialog({ packId, packName, onClose }: Props) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const [report, setReport] = useState<PackCheckReport | null>(null);
  const [pack, setPack] = useState<Pack | null>(null);
  const [busy, setBusy] = useState<string | null>("Loading last report");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    window.catkit
      .latestPackCheck(packId)
      .then(setReport)
      .catch((cause: unknown) => setError(message(cause)))
      .finally(() => setBusy(null));
    // Only for thumbnails; the check works without them.
    readPack(packId).then(setPack, () => {});
    return () => previousFocus?.focus();
  }, [packId]);

  async function run(): Promise<void> {
    setBusy("Checking in Godot");
    setError(null);
    try {
      setReport(await window.catkit.checkPack(packId));
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(null);
    }
  }

  const pieces = report?.pieces ?? [];
  const counts = { pass: 0, warn: 0, fail: 0 };
  for (const piece of pieces) counts[piece.status] += 1;
  // An issue repeated across pieces shows once, with the pieces it applies to.
  const { shared } = groupIssues<PieceIssue>(
    pieces.flatMap((piece) => piece.issues.map((text) => ({ piece, text }))),
    (issue) => issue.text,
    (issue) => issue.piece.modelId,
  );
  const sharedTexts = new Set(shared.map((group) => group.key));
  const problems = pieces
    .filter((piece) => piece.status !== "pass")
    .sort((a, b) => (a.status === b.status ? 0 : a.status === "fail" ? -1 : 1));
  const passing = pieces.filter((piece) => piece.status === "pass");
  const model = (id: string) => pack?.models.find((item) => item.id === id);

  return (
    <Modal
      label="Godot pack check"
      className="pack-check-modal"
      onClose={busy ? () => {} : onClose}
    >
      <header className="pack-check-header">
        <div>
          <h2>Godot pack check</h2>
          <p>{packName}</p>
        </div>
        <button
          ref={closeRef}
          type="button"
          className="plain-icon"
          aria-label="Close pack check"
          onClick={onClose}
          disabled={!!busy}
        >
          <X size={18} />
        </button>
      </header>
      <div className="pack-check-body">
        <p className="pack-check-rules" title={`Godot ${GODOT_VERSION}`}>
          Imports every ready model in headless Godot, with the collision a release adds. Each base
          and footprint centre must sit within 1 cm of the origin, its triangles under its budget
          and its collision must import, with each moving part's shape staying on it as its clips
          play; size, orientation and collision fit only warn.
        </p>
        {report ? (
          <>
            <div className="pack-check-summary">
              <div className="pack-check-counts">
                {(["fail", "warn", "pass"] as const).map((status) => (
                  <span key={status} className={`pack-check-count ${counts[status] ? status : ""}`}>
                    <StatusIcon status={status} />
                    {counts[status]} {status}
                  </span>
                ))}
              </div>
              <span>
                {new Date(report.checkedAt).toLocaleString()} · Godot {report.godotVersion} · saved
                with the pack
              </span>
            </div>
            {shared.map((group) => {
              const failing = group.issues.some(({ piece }) => piece.status === "fail");
              return (
                <div
                  key={group.key}
                  className={`pack-check-shared ${failing ? "fail" : "warn"}`}
                  role="group"
                  aria-label={`${group.key}: ${plural(group.owners.length, "piece")}`}
                >
                  <StatusIcon status={failing ? "fail" : "warn"} />
                  <div>
                    <p>{group.key}</p>
                    <div className="pack-check-shared-pieces">
                      {group.issues
                        .filter(
                          ({ piece }, index, list) =>
                            list.findIndex((other) => other.piece === piece) === index,
                        )
                        .map(({ piece }) => (
                          <PieceThumb
                            key={piece.modelId}
                            packId={packId}
                            model={model(piece.modelId)}
                            name={piece.name}
                          />
                        ))}
                    </div>
                  </div>
                  <small>{plural(group.owners.length, "piece")}</small>
                </div>
              );
            })}
            {problems.length ? (
              <>
                <PieceTable packId={packId} pieces={problems} model={model} hidden={sharedTexts} />
                {!!passing.length && (
                  <details className="pack-check-passing">
                    <summary>
                      {passing.length} {passing.length === 1 ? "piece passes" : "pieces pass"}
                    </summary>
                    <PieceTable
                      packId={packId}
                      pieces={passing}
                      model={model}
                      hidden={sharedTexts}
                    />
                  </details>
                )}
              </>
            ) : (
              <>
                <p className="pack-check-clean">
                  <CircleCheck size={15} /> Every checked piece passes.
                </p>
                {!!passing.length && (
                  <PieceTable packId={packId} pieces={passing} model={model} hidden={sharedTexts} />
                )}
              </>
            )}
            {groupIssues(
              report.skipped,
              (item) => item.reason,
              (item) => item.modelId,
              1,
            ).shared.map((group) => (
              <div key={group.key} className="pack-check-skipped">
                <p>
                  Not checked · {group.key.replace(/\.$/, "")} ·{" "}
                  {plural(group.owners.length, "piece")}
                </p>
                <div className="pack-check-shared-pieces">
                  {group.issues.map((item) => (
                    <PieceThumb
                      key={item.modelId}
                      packId={packId}
                      model={model(item.modelId)}
                      name={item.name}
                    />
                  ))}
                </div>
              </div>
            ))}
          </>
        ) : (
          !busy && (
            <p className="pack-check-note">
              This pack has not been checked yet. Run the check to import every ready model in
              Godot.
            </p>
          )
        )}
      </div>
      <footer className="pack-check-footer">
        <button
          type="button"
          className="primary-button"
          disabled={!!busy}
          onClick={() => void run()}
        >
          <Play size={15} /> {report ? "Check again" : "Run check"}
        </button>
        {busy && <span role="status">{busy}…</span>}
        {error && (
          <span className="pack-check-error" role="alert">
            {error}
          </span>
        )}
      </footer>
    </Modal>
  );
}

function PieceThumb({
  packId,
  model,
  name,
}: {
  packId: string;
  model: PackModel | undefined;
  name: string;
}) {
  return (
    <span className="pack-check-thumb" role="img" aria-label={name} title={name}>
      {model && <ModelThumbnail packId={packId} model={model} />}
    </span>
  );
}

function PieceTable({
  packId,
  pieces,
  model,
  hidden,
}: {
  packId: string;
  pieces: PieceCheck[];
  model(id: string): PackModel | undefined;
  /** Issues already shown once above for several pieces. */
  hidden: ReadonlySet<string>;
}) {
  return (
    <div className="pack-check-table-wrap">
      <table className="pack-check-table">
        <thead>
          <tr>
            <th>Piece</th>
            <th>Tris</th>
            <th>Mats</th>
            <th>Size W×H×D (m)</th>
            <th>Base (cm)</th>
            <th>Footprint X, Z (cm)</th>
            <th>Collision</th>
          </tr>
        </thead>
        <tbody>
          {pieces.map((piece) => {
            const issues = piece.issues.filter((issue) => !hidden.has(issue));
            const sharedCount = piece.issues.length - issues.length;
            return (
              <tr key={piece.modelId} className={piece.status}>
                <td>
                  <div className="pack-check-piece">
                    <PieceThumb packId={packId} model={model(piece.modelId)} name={piece.name} />
                    <div>
                      <strong>
                        <StatusIcon status={piece.status} /> {piece.name}
                      </strong>
                      <small title={piece.revisionId}>
                        Version {piece.revisionId.slice(0, 8)}
                        {sharedCount ? ` · ${plural(sharedCount, "shared issue")} above` : ""}
                      </small>
                      {issues.map((issue) => (
                        <span key={issue}>{issue}</span>
                      ))}
                      {!!piece.importErrors.length && (
                        <details>
                          <summary>Import errors</summary>
                          <ul>
                            {piece.importErrors.map((line, index) => (
                              <li key={index}>{line}</li>
                            ))}
                          </ul>
                        </details>
                      )}
                      {!!piece.clips?.length && (
                        <small>
                          Clips played in Godot
                          {piece.clips.some((clip) => clip.fbx) ? " from GLB and FBX" : ""}:{" "}
                          {piece.clips
                            .map(
                              (clip) =>
                                `${clip.name}${clip.loop ? " (loops)" : ""}${clip.rootTravel ? ` (root motion ${clip.rootTravel.toFixed(2)} m)` : ""}`,
                            )
                            .join(", ")}
                        </small>
                      )}
                      {piece.skeleton && (
                        <small>
                          Standard humanoid skeleton
                          {piece.shared
                            ? `; plays ${piece.shared.from}'s ${piece.shared.clips
                                .map((clip) => clip.name)
                                .join(", ")} in Godot, lowest point within ${Math.max(
                                0,
                                ...piece.shared.clips.map((clip) => clip.groundDifference * 100),
                              ).toFixed(1)} cm of its own`
                            : ""}
                        </small>
                      )}
                      {piece.pivot && (
                        <small>
                          Declared pivot, {describePivot(piece.pivot) || "no axis held"}:{" "}
                          {piece.pivot.reason}
                        </small>
                      )}
                      {piece.grid && (
                        <small>
                          Kit grid:{" "}
                          {Object.entries(piece.grid)
                            .map(([axis, cell]) => `${axis.toUpperCase()} ${cell} m`)
                            .join(", ")}
                        </small>
                      )}
                      {piece.footprintException && (
                        <small>Footprint exception: {piece.footprintException}</small>
                      )}
                    </div>
                  </div>
                </td>
                <td>
                  {piece.triangles?.toLocaleString() ?? "—"}
                  {piece.triangleBudget && (
                    <small> / {piece.triangleBudget.triangles.toLocaleString()}</small>
                  )}
                </td>
                <td>{piece.materials ?? "—"}</td>
                <td>{piece.dimensions?.map((value) => value.toFixed(2)).join(" × ") ?? "—"}</td>
                <td>{cm(piece.baseHeight)}</td>
                <td>
                  {piece.footprintCentre
                    ? piece.footprintCentre.map((value) => cm(value)).join(", ")
                    : "—"}
                </td>
                <td>{piece.collision ? describeCollision(piece.collision, true) : "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

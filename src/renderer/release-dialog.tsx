import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  CircleCheck,
  CircleDashed,
  CircleX,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  History,
  Images,
  LoaderCircle,
  Package,
  TriangleAlert,
  User,
  X,
} from "@/icons.tsx";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { selectedRevision, type ModelPatch, type Pack, type PackModel } from "@shared/pack.ts";
import {
  blockingIssues,
  nextReleaseVersion,
  planStorePack,
  releaseChanges,
  showcaseScene,
  storePackFileName,
  validReleaseVersion,
  type BuiltStorePack,
  type ReleaseCheck,
  type StoreIssue,
  type StoreRelease,
} from "@shared/store-pack.ts";
import { describeLicense, knownLicenses } from "@shared/licenses.ts";
import { Modal } from "./modal.tsx";
import { ModelThumbnail } from "./model-thumbnail.tsx";
import { groupIssues } from "./issue-groups.ts";
import { ensureTurnaround } from "./model-turnaround.ts";
import { exportShowcaseScene } from "./showcase-scene.ts";
import {
  elapsed,
  storeImages,
  useNow,
  useStoreImages,
  type StoreImagesJob,
} from "./store-images.tsx";
import { STORE_IMAGES, planStoreImages } from "@shared/store-images.ts";
import "./settings-dialog.css";
import "./release-dialog.css";

type Props = {
  pack: Pack;
  onChanged(pack: Pack): void;
  /** Selects the model in the studio; the dialog closes. */
  onOpenModel(modelId: string): void;
  /** Opens the Godot pack check; the dialog closes. */
  onOpenCheck(): void;
  onClose(): void;
};

type Build =
  | { phase: "idle" }
  | { phase: "building"; step: 0 | 1 | 2; detail?: string; done: number; total: number }
  | { phase: "built"; built: BuiltStorePack; version: string; pieces: number };

const STATUS = { planned: "Planned", "in-progress": "In progress", ready: "Ready" } as const;
const BUILD_STEPS = [
  "Rendering turnaround previews",
  "Assembling the showcase scene",
  "Writing the ZIP",
] as const;

/** The build's own message is a list. */
const mainProcessError = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** Up to three names, then how many more. */
const names = (list: string[]) =>
  list.length > 3 ? `${list.slice(0, 3).join(", ")} and ${list.length - 3} more` : list.join(", ");

/** "1 new, 2 updated" against the release before; empty for the first. */
function changeSummary(changes: ReturnType<typeof releaseChanges>): string {
  if (!changes) return "";
  const parts = [
    changes.added.length && `${changes.added.length} new`,
    changes.updated.length && `${changes.updated.length} updated`,
    changes.collisionChanges.length && plural(changes.collisionChanges.length, "collision change"),
    changes.removed.length && `${changes.removed.length} left out`,
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "no changes";
}

export function ReleaseDialog({ pack, onChanged, onOpenModel, onOpenCheck, onClose }: Props) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const [section, setSection] = useState<"new" | "images" | "history">("new");
  const [check, setCheck] = useState<ReleaseCheck | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [build, setBuild] = useState<Build>({ phase: "idle" });
  const [buildErrors, setBuildErrors] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [wip, setWip] = useState(false);
  const imagesJob = useStoreImages();
  const now = useNow(imagesJob?.state === "running");
  const [choosingFolder, setChoosingFolder] = useState(false);
  const building = build.phase === "building";
  const history = pack.releaseHistory ?? [];

  useEffect(() => {
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    return () => previousFocus?.focus();
  }, []);

  // The checks run on open and again whenever the pack changes.
  useEffect(() => {
    let live = true;
    window.catkit.releaseCheck(pack.id).then(
      (result) => {
        if (live) setCheck(result);
      },
      (cause: unknown) => {
        if (live) setError(mainProcessError(cause));
      },
    );
    return () => {
      live = false;
    };
  }, [pack]);

  async function change(work: () => Promise<Pack>): Promise<void> {
    setSaving(true);
    setError(null);
    try {
      onChanged(await work());
    } catch (cause) {
      setError(mainProcessError(cause));
    } finally {
      setSaving(false);
    }
  }

  // One update at a time, as each saves the pack; the dialog refreshes once at the end.
  function updateModels(modelIds: string[], patch: ModelPatch): void {
    void change(async () => {
      let latest = pack;
      for (const id of modelIds) latest = await window.catkit.updateModel(pack.id, id, patch);
      return latest;
    });
  }

  // Suggested from History here, so it follows a build at once.
  const target = version ?? nextReleaseVersion(history);
  const includeFbx = pack.releaseFbx !== false;
  const formats = includeFbx ? "GLB and FBX" : "GLB";

  async function buildRelease(): Promise<void> {
    setBuildErrors([]);
    setError(null);
    setNotice(null);
    const { pieces } = planStorePack(pack, { wip });
    const total = pieces.length;
    const stopProgress = window.catkit.onReleaseProgress(({ label, done = 0, total = 0 }) =>
      setBuild({ phase: "building", step: 2, detail: label, done, total }),
    );
    let reserved = false;
    try {
      setBuild({ phase: "building", step: 0, detail: "Preparing the release", done: 0, total });
      await window.catkit.releaseActive(pack.id, true);
      reserved = true;
      for (const [index, piece] of pieces.entries()) {
        const detail = `Rendering ${piece.name}`;
        setBuild({ phase: "building", step: 0, detail, done: index, total });
        const model = pack.models.find((item) => item.id === piece.modelId)!;
        await ensureTurnaround(pack.id, model.id, selectedRevision(model)!);
      }
      const scene = showcaseScene(pack)!;
      setBuild({ phase: "building", step: 1, detail: scene.name, done: 0, total: 0 });
      const showcase = await exportShowcaseScene(pack, scene);
      setBuild({
        phase: "building",
        step: 2,
        detail: includeFbx ? "Checking FBX copies" : "Preparing the ZIP",
        done: 0,
        total: 0,
      });
      const built = await window.catkit.buildStorePack(pack.id, showcase, target, wip);
      if (!built) {
        setBuild({ phase: "idle" });
        setNotice("Saving was cancelled. Nothing was built.");
        return;
      }
      onChanged(built.pack);
      // A WIP build isn't in History, so the version stays as typed for the real release.
      if (!wip) setVersion(null);
      setBuild({ phase: "built", built, version: target, pieces: pieces.length });
    } catch (cause) {
      setBuild({ phase: "idle" });
      setBuildErrors(mainProcessError(cause).split("\n"));
    } finally {
      stopProgress();
      if (reserved) await window.catkit.releaseActive(pack.id, false);
    }
  }

  async function showFile(file: Pick<StoreRelease, "fileName" | "sha256">): Promise<void> {
    setNotice(null);
    if (!(await window.catkit.showReleaseFile(pack.id, file.sha256)))
      setNotice(`${file.fileName} is no longer where it was saved.`);
  }

  const empty = check !== null && check.pieces.length === 0;
  const blockers = check ? blockingIssues(check.issues, wip) : [];
  // A WIP build leaves out pieces with no GLB, so it needs at least one that has one.
  const nothingToInclude = wip && !!check && !check.pieces.some((piece) => piece.revisionId);
  const ignored =
    wip && check ? check.issues.filter((issue) => !issue.warning).length - blockers.length : 0;
  const validVersion = validReleaseVersion(target);

  let page: ReactNode;
  let footer: ReactNode = null;
  if (section === "history") {
    page = <HistoryPage pack={pack} history={history} check={check} onShow={showFile} />;
  } else if (section === "images") {
    [page, footer] = storeImagesPage({
      pack,
      job: imagesJob,
      now,
      choosing: choosingFolder,
      onStart: async () => {
        setError(null);
        setChoosingFolder(true);
        try {
          const folder = await window.catkit.chooseStoreImagesFolder(pack.id);
          if (folder) storeImages.start(pack, folder);
        } catch (cause) {
          setError(mainProcessError(cause));
        } finally {
          setChoosingFolder(false);
        }
      },
      onClose,
    });
  } else if (build.phase === "building") {
    page = <BuildingPage build={build} version={target} packName={pack.name} wip={wip} />;
    footer = (
      <>
        <span className="release-status">{build.detail ?? BUILD_STEPS[build.step]}…</span>
        <button type="button" className="primary-button" disabled>
          <LoaderCircle size={15} className="release-spin" aria-hidden="true" /> Building
        </button>
      </>
    );
  } else if (build.phase === "built") {
    const { built } = build;
    const { zip } = built;
    page = (
      <div className="release-done">
        <span className="release-done-icon">
          <CircleCheck size={24} aria-hidden="true" />
        </span>
        <h3>
          v{build.version}
          {built.wip ? "-wip" : ""} is built
        </h3>
        <p>
          {plural(build.pieces, "piece")} · {formatBytes(zip.bytes)}.{" "}
          {built.wip
            ? "A work in progress: not recorded in History, and the version is still free."
            : "Recorded in History."}
        </p>
        <code title={zip.path}>{zip.path}</code>
        <div className="release-actions">
          <button type="button" className="primary-button" onClick={() => void showFile(zip)}>
            <FolderOpen size={15} aria-hidden="true" /> Show in folder
          </button>
          <button
            type="button"
            className="secondary-button"
            onClick={() =>
              void navigator.clipboard
                .writeText(zip.path)
                .then(() => setNotice("Path copied."))
                .catch((cause: unknown) => setError(mainProcessError(cause)))
            }
          >
            Copy path
          </button>
        </div>
      </div>
    );
    footer = (
      <>
        <span className="release-status">
          {built.wip
            ? "Untick Export as WIP to build the release."
            : `The next build suggests v${nextReleaseVersion(history)}.`}
        </span>
        <button type="button" className="secondary-button" onClick={onClose}>
          Done
        </button>
      </>
    );
  } else if (empty) {
    page = (
      <div className="release-empty">
        <span>
          <Package size={20} aria-hidden="true" />
        </span>
        <h3>Nothing to release yet</h3>
        <p>
          A release holds every deliverable model marked Ready. Make or import a model, then mark it
          Ready in the inspector.
        </p>
      </div>
    );
  } else {
    const changes = check?.changes;
    page = (
      <>
        <h3>New release</h3>
        <p className="release-intro">
          The store ZIP includes every Ready deliverable as {formats}, plus any Blend and VOX
          sources the selected versions have. It also includes previews, palettes, a showcase scene
          with its picture and LICENSE.txt.
        </p>
        <div className="release-version">
          <label htmlFor="release-version">Version</label>
          <input
            id="release-version"
            value={target}
            maxLength={19}
            spellCheck={false}
            aria-invalid={!validVersion}
            onChange={(event) => setVersion(event.target.value.trim())}
          />
          <span className="release-file">
            {storePackFileName(pack.name, target || "1.0", { wip })}
          </span>
          <span className="release-since">
            {wip
              ? "WIP build: not recorded in History"
              : history.some((release) => release.version === target)
                ? `Replaces v${target} in History`
                : history.length
                  ? `Since v${history.at(-1)!.version}: ${changeSummary(changes ?? null)}`
                  : "First release"}
          </span>
        </div>
        {check ? (
          <ul className="release-checklist">
            <PiecesRow
              pack={pack}
              check={check}
              disabled={saving}
              onMarkReady={(ids) => updateModels(ids, { status: "ready" })}
              onLeaveOut={(ids) => updateModels(ids, { role: "scene-support" })}
              onOpen={onOpenModel}
            />
            <LicenseRow
              pack={pack}
              issue={check.issues.find((issue) => issue.area === "license")}
              disabled={saving}
              onSave={(license) => change(() => window.catkit.updatePack(pack.id, { license }))}
            />
            <NotesRow
              pack={pack}
              disabled={saving}
              onSave={(releaseNotes) =>
                change(() => window.catkit.updatePack(pack.id, { releaseNotes }))
              }
            />
            <SceneRow
              pack={pack}
              issue={check.issues.find((issue) => issue.area === "scene")}
              disabled={saving}
              onPick={(showcaseSceneId) =>
                void change(() => window.catkit.updatePack(pack.id, { showcaseSceneId }))
              }
            />
            <GodotRow godot={check.godot} onOpenCheck={onOpenCheck} />
          </ul>
        ) : (
          !error && <p className="release-intro">Checking the pack…</p>
        )}
        {!!buildErrors.length && (
          <div className="release-build-errors" role="alert">
            <strong>The build stopped</strong>
            <ul>
              {buildErrors.map((issue, index) => (
                <li key={index}>{issue}</li>
              ))}
            </ul>
          </div>
        )}
      </>
    );
    const status = !check
      ? ""
      : blockers.length
        ? `Fix ${plural(blockers.length, "problem")} to build`
        : nothingToInclude
          ? "No piece has a GLB to include yet"
          : !validVersion
            ? "Use a version such as 1.0 or 1.2.1"
            : wip
              ? `WIP: ${ignored ? `${plural(ignored, "problem")} ignored` : "no problems"}; pieces without a GLB are left out`
              : `${plural(check.pieces.length, "piece")} as ${formats}`;
    footer = (
      <>
        <span
          className={`release-status${blockers.length || nothingToInclude || !validVersion ? " bad" : ""}`}
        >
          {status}
        </span>
        <label
          className="release-wip"
          title="Include FBX copies in this pack’s releases. Requires Blender."
        >
          <input
            type="checkbox"
            checked={includeFbx}
            disabled={saving}
            onChange={(event) => {
              const releaseFbx = event.target.checked;
              void change(() => window.catkit.updatePack(pack.id, { releaseFbx }));
            }}
          />
          Include FBX
        </label>
        <label
          className="release-wip"
          title="Build anyway, ignoring problems with pieces. Named -wip and not added to History."
        >
          <input type="checkbox" checked={wip} onChange={(event) => setWip(event.target.checked)} />
          Export as WIP
        </label>
        <button
          type="button"
          className="primary-button"
          disabled={!check || !!blockers.length || nothingToInclude || !validVersion || saving}
          onClick={() => void buildRelease()}
        >
          <Package size={15} aria-hidden="true" /> Build v{target}
          {wip ? "-wip" : ""}…
        </button>
      </>
    );
  }

  return (
    <Modal
      label="Releases"
      className="settings-modal release-modal"
      onClose={building ? () => {} : onClose}
    >
      <nav className="settings-nav" aria-label="Release sections">
        <h2>Releases</h2>
        <p className="release-pack-name">{pack.name}</p>
        <button
          type="button"
          aria-current={section === "new" ? "page" : undefined}
          disabled={building}
          onClick={() => {
            setNotice(null);
            if (build.phase === "built") setBuild({ phase: "idle" });
            setSection("new");
          }}
        >
          <Package size={15} aria-hidden="true" /> New release
        </button>
        <button
          type="button"
          aria-current={section === "images" ? "page" : undefined}
          disabled={building}
          onClick={() => {
            setNotice(null);
            setError(null);
            if (build.phase === "built") setBuild({ phase: "idle" });
            setSection("images");
          }}
        >
          <Images size={15} aria-hidden="true" /> Store images
        </button>
        <button
          type="button"
          aria-current={section === "history" ? "page" : undefined}
          disabled={building}
          onClick={() => {
            setNotice(null);
            if (build.phase === "built") setBuild({ phase: "idle" });
            setSection("history");
          }}
        >
          <History size={15} aria-hidden="true" /> History
          <span className="release-count">{history.length}</span>
        </button>
      </nav>
      <div className="release-page">
        <button
          ref={closeRef}
          type="button"
          className="release-close"
          aria-label="Close releases"
          disabled={building}
          onClick={onClose}
        >
          <X size={18} aria-hidden="true" />
        </button>
        <div className="release-body">
          {page}
          {(error || notice) && (
            <p className={error ? "release-message bad" : "release-message"} role="status">
              {error ?? notice}
            </p>
          )}
        </div>
        {footer && <footer className="release-footer">{footer}</footer>}
      </div>
    </Modal>
  );
}

function Mark({ kind }: { kind: "ok" | "bad" | "warn" | "todo" }) {
  const Icon = { ok: CircleCheck, bad: CircleX, warn: TriangleAlert, todo: CircleDashed }[kind];
  const label = { ok: "Passed", bad: "Needs attention", warn: "Warning", todo: "Not run" }[kind];
  return (
    <span className={`release-mark ${kind}`} role="img" aria-label={label}>
      <Icon size={18} aria-hidden="true" />
    </span>
  );
}

function PiecesRow({
  pack,
  check,
  disabled,
  onMarkReady,
  onLeaveOut,
  onOpen,
}: {
  pack: Pack;
  check: ReleaseCheck;
  disabled: boolean;
  onMarkReady(modelIds: string[]): void;
  onLeaveOut(modelIds: string[]): void;
  onOpen(modelId: string): void;
}) {
  // A warning repeated across pieces, such as one file-name rule, shows once.
  const { shared, rest } = groupIssues(
    check.issues.filter((issue) => issue.modelId),
    (issue) => (issue.warning ? (issue.group ?? issue.text) : null),
    (issue) => issue.modelId!,
  );
  const byPiece = new Map<string, StoreIssue[]>();
  for (const issue of rest)
    byPiece.set(issue.modelId!, [...(byPiece.get(issue.modelId!) ?? []), issue]);
  const blocked = (id: string) => byPiece.get(id)?.some((issue) => !issue.warning) ?? false;
  const attention = check.pieces
    .filter((piece) => byPiece.has(piece.modelId))
    .sort((a, b) => Number(blocked(b.modelId)) - Number(blocked(a.modelId)));
  // Pieces whose problems read the same, such as a hundred planned models with no GLB, share
  // one row with bulk actions. Larger groups come first, then single pieces in their order.
  const rows = groupIssues(
    attention,
    (piece) =>
      byPiece
        .get(piece.modelId)!
        .map((issue) => issue.text)
        .join("\n"),
    (piece) => piece.modelId,
    1,
  ).shared;
  const groups = rows.filter((row) => row.owners.length > 1);
  const singles = rows.filter((row) => row.owners.length === 1).map((row) => row.issues[0]!);
  const sharedWarned = new Set(shared.flatMap((group) => group.owners));
  // Pieces with a shared warning already show in that warning's strip, so only pieces that
  // pass every check fold away; mounting a few hundred thumbnails nobody asked for is slow.
  const passing = check.pieces.filter(
    (piece) => !byPiece.has(piece.modelId) && !sharedWarned.has(piece.modelId),
  );
  const [showPassing, setShowPassing] = useState(false);
  const collisions = check.changes?.collisionChanges ?? [];
  const [expanded, setExpanded] = useState<boolean>();
  const showCollisions = expanded ?? collisions.length <= 3;
  const blockedCount = attention.filter((piece) => blocked(piece.modelId)).length;
  const warned = check.pieces.filter(
    (piece) =>
      !blocked(piece.modelId) && (byPiece.has(piece.modelId) || sharedWarned.has(piece.modelId)),
  ).length;
  const model = (id: string) => pack.models.find((item) => item.id === id) as PackModel;
  const changes = new Map(check.pieces.map((piece) => [piece.modelId, piece.change]));
  const total = check.pieces.length;
  // Each piece's own numbers, such as its material count, go in its thumbnail's tooltip.
  const strip = (ids: string[], aria: string, detail?: (id: string) => string[]) => (
    <div className="release-shared-pieces" role="group" aria-label={aria}>
      {ids.map((id) => {
        const change = changes.get(id);
        const label = [
          `Open ${model(id).name}${change ? ` (${change})` : ""}`,
          ...(detail?.(id) ?? []),
        ].join("\n");
        return (
          <button
            key={id}
            type="button"
            title={label}
            aria-label={label}
            data-change={change}
            onClick={() => onOpen(id)}
          >
            <ModelThumbnail packId={pack.id} model={model(id)} />
          </button>
        );
      })}
    </div>
  );
  return (
    <li>
      <Mark kind={blockedCount ? "bad" : warned ? "warn" : "ok"} />
      <div className="release-row-head">
        <strong>Pieces</strong>
        <span className={blockedCount ? "bad" : undefined}>
          {blockedCount ? `${blockedCount} of ${total} need attention` : `${total} ready`}
          {warned ? ` · ${plural(warned, "warning")}` : ""}
        </span>
      </div>
      <p>Every deliverable model. Scene support models are left out.</p>
      {!!collisions.length && (
        <>
          <button
            type="button"
            className="release-fold"
            aria-expanded={showCollisions}
            onClick={() => setExpanded(!showCollisions)}
          >
            {showCollisions ? (
              <ChevronDown size={14} aria-hidden="true" />
            ) : (
              <ChevronRight size={14} aria-hidden="true" />
            )}
            {plural(collisions.length, "collision change")}
          </button>
          {showCollisions && (
            <div className="release-issues">
              {collisions.map(({ modelId, name, before, after }) => (
                <div className="release-issue" key={modelId}>
                  <ModelThumbnail packId={pack.id} model={model(modelId)} />
                  <div>
                    <strong>{name}</strong>
                    <p className="release-collision">
                      {before} → {after}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}
      {groups.map((row) => {
        const first = row.issues[0]!;
        const isBlocked = blocked(first.modelId);
        return (
          <div key={row.key} className={`release-shared-issue${isBlocked ? " blocking" : ""}`}>
            {isBlocked ? (
              <CircleX size={14} aria-hidden="true" />
            ) : (
              <TriangleAlert size={14} aria-hidden="true" />
            )}
            <div>
              {byPiece.get(first.modelId)!.map((issue, index) => (
                <p key={index} className={issue.warning ? undefined : "bad"}>
                  {issue.text}
                </p>
              ))}
              {strip(row.owners, `${plural(row.owners.length, "piece")} with these problems`)}
              <div className="release-issue-actions">
                {first.status !== "ready" && (
                  <button
                    type="button"
                    className="small-button"
                    disabled={disabled}
                    onClick={() => onMarkReady(row.owners)}
                  >
                    Mark all ready
                  </button>
                )}
                {isBlocked && (
                  <button
                    type="button"
                    className="text-button release-quiet"
                    disabled={disabled}
                    title="Make them scene support, so releases leave them out"
                    onClick={() => onLeaveOut(row.owners)}
                  >
                    Leave out all
                  </button>
                )}
              </div>
            </div>
            <small>{plural(row.owners.length, "piece")}</small>
          </div>
        );
      })}
      {shared.map((group) => (
        <div key={group.key} className="release-shared-issue">
          <TriangleAlert size={14} aria-hidden="true" />
          <div>
            <p>{group.key}</p>
            {strip(
              group.owners,
              `${plural(group.owners.length, "piece")} with this warning`,
              (id) =>
                group.issues
                  .filter((issue) => issue.modelId === id && issue.text !== group.key)
                  .map((issue) => issue.text),
            )}
          </div>
          <small>{plural(group.owners.length, "piece")}</small>
        </div>
      ))}
      {!!singles.length && (
        <div className="release-issues">
          {singles.map((piece) => {
            const isBlocked = blocked(piece.modelId);
            return (
              <div key={piece.modelId} className="release-issue">
                <ModelThumbnail packId={pack.id} model={model(piece.modelId)} />
                <div>
                  <strong>{piece.name}</strong>
                  {piece.status !== "ready" && (
                    <span className="release-piece-status">
                      <span className={`status-dot ${piece.status}`} /> {STATUS[piece.status]}
                    </span>
                  )}
                  {byPiece.get(piece.modelId)!.map((issue, index) => (
                    <p key={index} className={issue.warning ? "warn" : "bad"}>
                      {issue.text}
                    </p>
                  ))}
                </div>
                <div className="release-issue-actions">
                  {piece.status !== "ready" && (
                    <button
                      type="button"
                      className="small-button"
                      disabled={disabled}
                      onClick={() => onMarkReady([piece.modelId])}
                    >
                      Mark ready
                    </button>
                  )}
                  <button
                    type="button"
                    className="small-button"
                    disabled={disabled}
                    onClick={() => onOpen(piece.modelId)}
                  >
                    Open
                  </button>
                  {isBlocked && (
                    <button
                      type="button"
                      className="text-button release-quiet"
                      disabled={disabled}
                      title="Make it scene support, so releases leave it out"
                      onClick={() => onLeaveOut([piece.modelId])}
                    >
                      Leave out
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {!!passing.length && (
        <>
          <button
            type="button"
            className="release-fold"
            aria-expanded={showPassing}
            onClick={() => setShowPassing(!showPassing)}
          >
            {showPassing ? (
              <ChevronDown size={14} aria-hidden="true" />
            ) : (
              <ChevronRight size={14} aria-hidden="true" />
            )}
            {passing.length === 1 ? "1 piece passes" : `${passing.length} pieces pass`}
          </button>
          {showPassing && (
            <div className="release-pieces">
              {passing.map((piece) => (
                <button
                  type="button"
                  key={piece.modelId}
                  className="release-piece"
                  title={`Open ${piece.name}`}
                  onClick={() => onOpen(piece.modelId)}
                >
                  {piece.change && (
                    <span className={`release-tag ${piece.change}`}>
                      {piece.change === "new" ? "New" : "Updated"}
                    </span>
                  )}
                  <ModelThumbnail packId={pack.id} model={model(piece.modelId)} />
                  <span>
                    <strong>{piece.name}</strong>
                    <small>Version {piece.versionNumber}</small>
                  </span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
      {!!check.removed.length && (
        <p>Not in this release, unlike the last one: {check.removed.join(", ")}.</p>
      )}
    </li>
  );
}

function LicenseRow({
  pack,
  issue,
  disabled,
  onSave,
}: {
  pack: Pack;
  issue: StoreIssue | undefined;
  disabled: boolean;
  onSave(license: string): Promise<void>;
}) {
  const saved = pack.license?.trim() ?? "";
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(pack.license ?? "");
  const [profileLicense, setProfileLicense] = useState("");
  const open = editing || !saved;

  useEffect(() => {
    void window.catkit.getProfile().then(
      (profile) => setProfileLicense(profile.license?.trim() ?? ""),
      () => {},
    );
  }, []);

  return (
    <li>
      <Mark kind={issue ? "bad" : "ok"} />
      <div className="release-row-head">
        <strong>License</strong>
        {issue ? (
          <span className="bad">{issue.text}</span>
        ) : (
          !open && (
            <button
              type="button"
              className="text-button release-quiet"
              onClick={() => {
                setDraft(pack.license ?? "");
                setEditing(true);
              }}
            >
              Edit
            </button>
          )
        )}
      </div>
      {open ? (
        <form
          className="release-license"
          onSubmit={(event) => {
            event.preventDefault();
            void onSave(draft).then(() => setEditing(false));
          }}
        >
          <textarea
            aria-label="License text"
            rows={4}
            value={draft}
            disabled={disabled}
            placeholder={`${Object.keys(knownLicenses).join(", ")}, or the whole text of another license`}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="release-actions">
            {profileLicense && !draft.trim() && (
              <button
                type="button"
                className="release-chip"
                onClick={() => setDraft(profileLicense)}
              >
                <User size={13} aria-hidden="true" /> Start from your profile: {profileLicense}
              </button>
            )}
            <span className="release-actions-end">
              {saved && (
                <button
                  type="button"
                  className="small-button"
                  disabled={disabled}
                  onClick={() => setEditing(false)}
                >
                  Cancel
                </button>
              )}
              <button
                className="small-button primary-button"
                disabled={disabled || !draft.trim() || draft === (pack.license ?? "")}
              >
                Save license
              </button>
            </span>
          </div>
        </form>
      ) : (
        <p className="release-license-preview">{describeLicense(saved)}</p>
      )}
    </li>
  );
}

/** Optional text for the README, so it starts closed and says only whether there is any. */
function NotesRow({
  pack,
  disabled,
  onSave,
}: {
  pack: Pack;
  disabled: boolean;
  onSave(releaseNotes: string): Promise<void>;
}) {
  const saved = pack.releaseNotes?.trim() ?? "";
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(saved);
  return (
    <li>
      <Mark kind="ok" />
      <div className="release-row-head">
        <strong>README notes</strong>
        {!editing && (
          <button
            type="button"
            className="text-button release-quiet"
            onClick={() => {
              setDraft(saved);
              setEditing(true);
            }}
          >
            {saved ? "Edit" : "Add"}
          </button>
        )}
      </div>
      {editing ? (
        <form
          className="release-license"
          onSubmit={(event) => {
            event.preventDefault();
            void onSave(draft).then(() => setEditing(false));
          }}
        >
          <textarea
            aria-label="README notes"
            rows={4}
            value={draft}
            maxLength={20_000}
            disabled={disabled}
            placeholder="Your own text at the top of README.txt"
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="release-actions">
            <span className="release-actions-end">
              <button
                type="button"
                className="small-button"
                disabled={disabled}
                onClick={() => setEditing(false)}
              >
                Cancel
              </button>
              <button
                className="small-button primary-button"
                disabled={disabled || draft.trim() === saved}
              >
                Save notes
              </button>
            </span>
          </div>
        </form>
      ) : (
        <p className="release-license-preview">
          {saved ? saved.split("\n")[0] : "None. The README lists the pieces and files by itself."}
        </p>
      )}
    </li>
  );
}

function SceneRow({
  pack,
  issue,
  disabled,
  onPick,
}: {
  pack: Pack;
  issue: StoreIssue | undefined;
  disabled: boolean;
  onPick(sceneId: string): void;
}) {
  return (
    <li>
      <Mark kind={issue ? "bad" : "ok"} />
      <div className="release-row-head">
        <strong>Showcase scene</strong>
        <Select value={showcaseScene(pack)?.id ?? ""} disabled={disabled} onValueChange={onPick}>
          <SelectTrigger aria-label="Showcase scene" className="release-select">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {pack.scenes.map((scene) => (
              <SelectItem key={scene.id} value={scene.id}>
                {scene.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <p className={issue ? "bad" : undefined}>
        {issue?.text ??
          "Exported as one GLB with its camera and lighting. The store images' cover and turn show it."}
      </p>
    </li>
  );
}

function GodotRow({ godot, onOpenCheck }: { godot: ReleaseCheck["godot"]; onOpenCheck(): void }) {
  const problems = godot && [
    ...(godot.failing.length ? [`${names(godot.failing.map(({ name }) => name))} failed.`] : []),
    ...(godot.changed.length
      ? [
          `${names(godot.changed)} ${godot.changed.length === 1 ? "wasn't" : "weren't"} checked at the current version.`,
        ]
      : []),
    ...(godot.failing.length || godot.changed.length
      ? [`Last check ${formatDate(godot.checkedAt)}; it doesn't block the build.`]
      : []),
  ];
  return (
    <li>
      <Mark kind={!godot ? "todo" : problems?.length ? "warn" : "ok"} />
      <div className="release-row-head">
        <strong>Godot check</strong>
        <button type="button" className="small-button" onClick={onOpenCheck}>
          {godot ? "Check again" : "Run check"}
        </button>
      </div>
      <p className={problems?.length ? "warn" : undefined}>
        {!godot
          ? "Not run yet. It doesn't block the build."
          : problems?.length
            ? problems.join(" ")
            : `Every piece passed on ${formatDate(godot.checkedAt)}.`}
      </p>
    </li>
  );
}

function BuildingPage({
  build,
  version,
  packName,
  wip,
}: {
  build: Extract<Build, { phase: "building" }>;
  version: string;
  packName: string;
  wip: boolean;
}) {
  return (
    <>
      <h3>
        Building v{version}
        {wip ? "-wip" : ""}
      </h3>
      <p className="release-intro">Keep CatKit open. Steps with nothing to do finish at once.</p>
      <ol className="release-steps" aria-label="Build progress">
        {BUILD_STEPS.map((label, index) => {
          const state = index < build.step ? "done" : index === build.step ? "current" : "todo";
          return (
            <li
              key={label}
              className={state}
              aria-current={state === "current" ? "step" : undefined}
            >
              {state === "done" ? (
                <Mark kind="ok" />
              ) : state === "current" ? (
                <LoaderCircle size={18} className="release-spin" aria-hidden="true" />
              ) : (
                <Mark kind="todo" />
              )}
              <span>
                {index === 2 ? `Writing ${storePackFileName(packName, version, { wip })}` : label}
              </span>
              {state === "current" && build.total > 0 && (
                <small>
                  {build.done} of {build.total}
                </small>
              )}
              {state === "current" && build.detail && (
                <p className="release-step-detail" aria-live="polite" title={build.detail}>
                  {build.detail}…
                </p>
              )}
              {state === "current" && build.total > 0 && (
                <span className="release-bar">
                  <i style={{ width: `${(build.done / build.total) * 100}%` }} />
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </>
  );
}

function HistoryPage({
  pack,
  history,
  check,
  onShow,
}: {
  pack: Pack;
  history: StoreRelease[];
  check: ReleaseCheck | null;
  onShow(release: StoreRelease): Promise<void>;
}) {
  const [opened, setOpened] = useState<string | null>(history.at(-1)?.sha256 ?? null);
  return (
    <>
      <h3>History</h3>
      <p className="release-intro">
        Each build records its piece versions and file hashes, so you know what you shipped.
      </p>
      {history.length ? (
        <ul className="release-history">
          {history
            .map((release, index) => ({ release, index }))
            .reverse()
            .map(({ release, index }) => {
              const open = opened === release.sha256;
              const changes = releaseChanges(release.pieces, history.slice(0, index));
              const collisions = new Map(
                changes?.collisionChanges.map((item) => [item.modelId, item]),
              );
              const changed = (id: string) =>
                changes?.added.includes(id)
                  ? "new"
                  : changes?.updated.includes(id)
                    ? "updated"
                    : null;
              return (
                <li key={release.sha256}>
                  <div className="release-history-head">
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() => setOpened(open ? null : release.sha256)}
                    >
                      {open ? (
                        <ChevronDown size={14} aria-hidden="true" />
                      ) : (
                        <ChevronRight size={14} aria-hidden="true" />
                      )}
                      <strong>v{release.version}</strong>
                      <span>{formatDate(release.createdAt)}</span>
                    </button>
                    {check?.savedFiles[index] === false ? (
                      <span className="release-moved">File moved</span>
                    ) : (
                      <button
                        type="button"
                        className="small-button"
                        onClick={() => void onShow(release)}
                      >
                        <FolderOpen size={14} aria-hidden="true" /> Show in folder
                      </button>
                    )}
                  </div>
                  <p className="release-history-sub">
                    {plural(release.pieces.length, "piece")} · {formatBytes(release.bytes)}
                    {changes ? ` · ${changeSummary(changes)}` : ""} · {release.fileName} ·{" "}
                    <span title={release.sha256}>sha256 {release.sha256.slice(0, 8)}</span>
                  </p>
                  {open && (
                    <table className="release-history-pieces">
                      <tbody>
                        {release.pieces.map((piece) => {
                          const tag = changed(piece.modelId);
                          const collision = collisions.get(piece.modelId);
                          const current = pack.models.find((item) => item.id === piece.modelId);
                          return (
                            <tr key={piece.modelId}>
                              <td>{current?.name ?? piece.name}</td>
                              <td title={piece.sha256}>
                                Version {piece.versionNumber}
                                {piece.revisionNote ? ` · ${piece.revisionNote}` : ""}
                                {collision && (
                                  <div className="release-collision">
                                    Collision · {collision.before} → {collision.after}
                                  </div>
                                )}
                              </td>
                              <td>
                                {tag && (
                                  <span className={`release-tag ${tag}`}>
                                    {tag === "new" ? "New" : "Updated"}
                                  </span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </li>
              );
            })}
        </ul>
      ) : (
        <p className="release-history-empty">
          No releases yet. Each build is recorded here with its piece versions.
        </p>
      )}
    </>
  );
}

/**
 * Store images: what they show, then their progress, then where they were saved, as
 * the page and its footer. The run carries on with the dialog closed, in a card above
 * the status bar.
 */
function storeImagesPage({
  pack,
  job,
  now,
  choosing,
  onStart,
  onClose,
}: {
  pack: Pack;
  job: StoreImagesJob | null;
  now: number;
  choosing: boolean;
  onStart(): Promise<void>;
  onClose(): void;
}): [ReactNode, ReactNode] {
  const plan = planStoreImages(pack);
  const current = job?.pack.id === pack.id ? job : null;
  const elsewhere = job?.state === "running" && !current ? job : null;

  if (current?.state === "running")
    return [
      <>
        <h3>Rendering store images</h3>
        <p className="release-intro">
          It renders out of sight, so your view stays as it is. Close this and keep working; a card
          above the status bar follows it.
        </p>
        <ol className="release-steps" aria-label="Store images progress">
          <li className="current" aria-current="step">
            <LoaderCircle size={18} className="release-spin" aria-hidden="true" />
            <span>{current.label}</span>
            <small>
              {current.done} of {current.total}
            </small>
            <span className="release-bar">
              <i style={{ width: `${(current.done / current.total) * 100}%` }} />
            </span>
          </li>
        </ol>
      </>,
      <>
        <span className="release-status">{elapsed(current, now)}</span>
        <button type="button" className="secondary-button" onClick={storeImages.cancel}>
          Cancel
        </button>
      </>,
    ];

  if (current?.state === "done" && !current.dismissed)
    return [
      <div className="release-done">
        <span className="release-done-icon">
          <CircleCheck size={24} aria-hidden="true" />
        </span>
        <h3>Store images saved</h3>
        <p>
          The cover, the grid, the turn and {plural(current.pieces, "piece image")} in{" "}
          {elapsed(current, now)}.
        </p>
        {current.previews && (
          <div className="store-images-previews">
            <img src={current.previews.cover} alt="The cover" />
            <img src={current.previews.grid} alt="The grid of every piece" />
          </div>
        )}
        <code title={current.folder}>{current.folder}</code>
        <div className="release-actions">
          <button
            type="button"
            className="primary-button"
            onClick={() => void window.catkit.showStoreImages(current.folder)}
          >
            <FolderOpen size={15} aria-hidden="true" /> Show in folder
          </button>
        </div>
      </div>,
      <>
        <span className="release-status">Rendering again replaces these images.</span>
        <button type="button" className="secondary-button" onClick={storeImages.dismiss}>
          Render again
        </button>
        <button
          type="button"
          className="secondary-button"
          onClick={() => {
            storeImages.dismiss();
            onClose();
          }}
        >
          Done
        </button>
      </>,
    ];

  const [coverSize, gridSize, spinSize] = [
    STORE_IMAGES.cover,
    STORE_IMAGES.grid,
    STORE_IMAGES.spin,
  ].map(([width, height]) => `${width}×${height}`);
  const scene = plan.scene?.name ?? "the showcase scene";
  const files = [
    ["cover.png", coverSize, `${scene} from its saved camera, with its effects`],
    ["grid.png", gridSize, `${plural(plan.pieces.length, "piece")} on one backdrop, in pack order`],
    ["spin.gif", spinSize, `One 4-second turn around ${scene}, under itch's 3 MB`],
    [
      "pieces/",
      `${STORE_IMAGES.piece}×${STORE_IMAGES.piece}`,
      "Each piece on the backdrop, three-quarters from the front right",
    ],
    ["itch-images.json", "", "The pack name, and which image is which piece"],
  ];
  const ended = current && !current.dismissed && current.state !== "done" ? current : null;
  return [
    <>
      <h3>Store images</h3>
      <p className="release-intro">
        The images for a store page such as itch.io, rendered by CatKit as the release ships the
        pack: each deliverable piece at its selected version, and the showcase scene.
      </p>
      <table className="store-images-files">
        <tbody>
          {files.map(([name, size, what]) => (
            <tr key={name}>
              <td>
                <code>{name}</code>
              </td>
              <td>{size}</td>
              <td>{what}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {ended && (
        <p className={`release-message${ended.state === "failed" ? " bad" : ""}`} role="status">
          {ended.error}
        </p>
      )}
    </>,
    <>
      <span className={`release-status${plan.problem ? " bad" : ""}`}>
        {plan.problem ??
          (elsewhere
            ? `Rendering ${elsewhere.pack.name}'s store images first`
            : "Saved into a folder of their own, replacing an earlier run's")}
      </span>
      <button
        type="button"
        className="primary-button"
        disabled={!!plan.problem || !!elsewhere || choosing}
        onClick={() => void onStart()}
      >
        <Images size={15} aria-hidden="true" /> Render store images…
      </button>
    </>,
  ];
}

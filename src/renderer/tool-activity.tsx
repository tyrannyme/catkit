import { createContext, useContext, useMemo, useRef, useState } from "react";
import {
  ArrowDownToLine,
  BadgeCheck,
  BookOpen,
  Box,
  Camera,
  Check,
  ChevronRight,
  CircleAlert,
  CircleSlash,
  Clapperboard,
  Clock3,
  Code,
  Eye,
  FileCode,
  Focus,
  FolderOpen,
  Gauge,
  Globe,
  GraduationCap,
  Hammer,
  History,
  ImageOff,
  ImagePlus,
  Images,
  Import,
  LayoutGrid,
  ListChecks,
  LoaderCircle,
  MessageCircleQuestion,
  Mountain,
  PackageCheck,
  PackagePlus,
  Paintbrush,
  Palette,
  PencilRuler,
  Save,
  ScanEye,
  Search,
  SquarePen,
  StickyNote,
  UserRoundSearch,
  WandSparkles,
  Wrench,
  X,
  type IconComponent,
} from "@/icons.tsx";
import type { Pack, PackModel } from "@shared/pack.ts";
import {
  activityByModel,
  activityDigest,
  entryVerbs,
  sourcePacks,
  summarizeActivity,
  toolLabel,
  toolPreview,
  type ToolPart,
} from "./chat-activity.ts";
import { blenderWaitLabel, type BlenderWait } from "./chat-failure.ts";
import { CaptureLightbox, CapturePreview, useCaptureAsset } from "./capture-preview.tsx";
import { ChatModelPreview } from "./chat-model-preview.tsx";
import { useOpenModel } from "./open-model.ts";
import { ModelThumbnail } from "./model-thumbnail.tsx";
import { PackThumbnail, usePack } from "./pack-thumbnail.tsx";
import {
  defaultReviewSelection,
  modelReviewParts,
  reviewCounts,
  reviewElapsedMs,
  reviewEntries,
  reviewerLabels,
  reviewRows,
  reviewStatus,
  type ReviewEntry,
  type ReviewStatus,
} from "./review-board.ts";
import { formatDuration } from "@shared/run-timing.ts";
import { displayError } from "./tool-error.ts";
import "./tool-activity.css";

const toolIcons: Record<string, IconComponent> = {
  pack_context: FolderOpen,
  list_models: FolderOpen,
  pack_module: FileCode,
  import_from_pack: Import,
  save_style: Paintbrush,
  project_palette: Palette,
  prepare_release: PackageCheck,
  read_asset_study: GraduationCap,
  save_work_checkpoint: Save,
  plan_model: PencilRuler,
  edit_model: SquarePen,
  plan_models: PencilRuler,
  edit_models: SquarePen,
  review: UserRoundSearch,
  add_sample_model: PackagePlus,
  arrange_playground: LayoutGrid,
  ground_playground: ArrowDownToLine,
  manage_playground_scene: Mountain,
  blender_create_model: Hammer,
  blender_refine_model: WandSparkles,
  blender_inspect_model: ScanEye,
  blender_query_model: Code,
  model_complexity: Gauge,
  play_model_clips: Clapperboard,
  playground_context: Eye,
  capture_playground: Camera,
  set_playground_camera: Focus,
  read_capture: Images,
  read_reference_image: Images,
  read_document: BookOpen,
  load_skill: BookOpen,
  todo: ListChecks,
  generate_reference_image: ImagePlus,
  generate_3d_model: Box,
  process_3d_model: Box,
  polyhaven_search: Globe,
  polyhaven_download: Globe,
  polyhaven_import_model: Box,
  web_search: Globe,
  eve__search: Search,
  ask_question: MessageCircleQuestion,
  save_pack_note: StickyNote,
  remove_pack_note: StickyNote,
};

// Only made artifacts earn the large preview under a batch; rows show what each call touched.
const producers = new Set([
  "capture_playground",
  "generate_reference_image",
  "generate_3d_model",
  "process_3d_model",
  "polyhaven_import_model",
  "blender_create_model",
  "blender_refine_model",
  "add_sample_model",
]);

const stateLabels: Record<ToolPart["state"], string> = {
  preparing: "Preparing",
  working: "In progress",
  waiting: "Awaiting approval",
  done: "Complete",
  failed: "Failed",
};

function ToolStateIcon({ state }: { state: ToolPart["state"] }) {
  if (state === "failed") return <CircleAlert size={13} aria-hidden="true" />;
  if (state === "done") return <Check size={13} aria-hidden="true" />;
  if (state === "waiting") return <Clock3 size={13} aria-hidden="true" />;
  return <LoaderCircle size={13} className="spin" aria-hidden="true" />;
}

function ToolStatus({ state }: { state: ToolPart["state"] }) {
  const label = stateLabels[state];
  const spelled = state === "failed" || state === "waiting";
  return (
    <span
      className="chat-tool-state"
      title={label}
      {...(spelled ? {} : { role: "img", "aria-label": label })}
    >
      <ToolStateIcon state={state} />
      {spelled && label}
    </span>
  );
}

/** Why a failed step failed, quietly under its row; the tooltip has all of it. */
function ToolError({ tool }: { tool: ToolPart }) {
  if (tool.state !== "failed" || !tool.error) return null;
  return (
    <span className="chat-tool-error" title={tool.error}>
      {displayError(tool.error)}
    </span>
  );
}

function ToolIcon({ tool }: { tool: ToolPart }) {
  const Icon = tool.review ? UserRoundSearch : (toolIcons[tool.name] ?? Wrench);
  return <Icon size={13} aria-hidden="true" />;
}

function ToolImageThumb({ packId, path, label }: { packId: string; path: string; label: string }) {
  const { url, error, onError } = useCaptureAsset(packId, path);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="chat-tool-thumb chat-tool-image"
        aria-label={`View ${label}`}
        title={label}
        onClick={() => setOpen(true)}
      >
        {error ? (
          <ImageOff size={13} aria-hidden="true" />
        ) : (
          <img
            src={url}
            alt=""
            loading="lazy"
            decoding="async"
            draggable={false}
            onError={onError}
          />
        )}
      </button>
      {open && (
        <CaptureLightbox
          packId={packId}
          items={[{ path, label }]}
          initialIndex={0}
          onClose={() => {
            setOpen(false);
            requestAnimationFrame(() => trigger.current?.focus());
          }}
        />
      )}
    </>
  );
}

const fromOtherPack = (tool: ToolPart, pack: Pack) =>
  tool.packId && tool.packId !== pack.id ? tool.packId : undefined;

/** A pack mentioned in chat that a batch read or copied from, shown as the pack. */
function SourcePackChip({ packId, copied }: { packId: string; copied: boolean }) {
  const name = usePack(packId)?.name ?? "another pack";
  const verb = copied ? "Copied from" : "Read";
  return (
    <span
      className="chat-activity-chip chat-activity-source"
      title={`${verb} ${name}, a pack mentioned in chat. It stays unchanged.`}
    >
      <PackThumbnail packId={packId} className="chat-tool-pack" iconSize={10} />
      {verb} <b>{name}</b>
    </span>
  );
}

function OtherPackName({ packId }: { packId: string }) {
  return <small>{usePack(packId)?.name ?? "another pack"}</small>;
}

function ToolVisual({ tool, pack }: { tool: ToolPart; pack: Pack }) {
  const other = fromOtherPack(tool, pack);
  if (other)
    return (
      <span className="chat-tool-visual">
        <PackThumbnail packId={other} className="chat-tool-thumb" iconSize={13} />
        <span className="chat-tool-badge">
          <ToolIcon tool={tool} />
        </span>
      </span>
    );
  const preview = toolPreview(tool, pack);
  if (!preview)
    return (
      <span className="chat-tool-icon">
        <ToolIcon tool={tool} />
      </span>
    );
  return (
    <span className="chat-tool-visual">
      {preview.kind === "image" ? (
        <ToolImageThumb packId={pack.id} path={preview.path} label={preview.label} />
      ) : (
        <ModelThumbnail packId={pack.id} model={preview.model} className="chat-tool-thumb" />
      )}
      <span className="chat-tool-badge">
        <ToolIcon tool={tool} />
      </span>
    </span>
  );
}

const verdicts = {
  ready: { label: "Approved", Icon: BadgeCheck },
  revise: { label: "Needs changes", Icon: CircleAlert },
  unavailable: { label: "Couldn't review", Icon: CircleSlash },
};

function ReviewImage({
  packId,
  image,
  onOpen,
}: {
  packId: string;
  image: { path: string; label: string };
  onOpen(trigger: HTMLButtonElement): void;
}) {
  const { url, error, onError } = useCaptureAsset(packId, image.path);
  return (
    <button
      type="button"
      className="chat-review-image"
      aria-label={`View ${image.label}`}
      title={image.label}
      onClick={(event) => onOpen(event.currentTarget)}
    >
      {error ? (
        <ImageOff size={14} aria-hidden="true" />
      ) : (
        <img src={url} alt="" loading="lazy" decoding="async" draggable={false} onError={onError} />
      )}
    </button>
  );
}

type ReviewData = NonNullable<ToolPart["review"]>;

/** Findings, why a review couldn't run, what the reviewer opened and the renders it saw. */
function ReviewDetails({
  review,
  status,
  packId,
}: {
  review: ReviewData;
  status: ReviewStatus;
  packId: string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const shown = review.defects.length > 4 ? review.defects.slice(0, 3) : review.defects;
  const hidden = review.defects.slice(shown.length);
  return (
    <>
      {review.carriedOver && (
        <p className="chat-review-reason">
          {review.moved
            ? `Moved by ${review.moved.map((value) => (value * 100).toFixed(1)).join(", ")} cm since its approval and otherwise unchanged, so that approval was carried over without a new review.`
            : "Unchanged since its last review, so that verdict was carried over without a new one."}
        </p>
      )}
      {review.skipped && (
        <p className="chat-review-reason">
          {review.mode === "blockout"
            ? "Review is skipped in the agent setup, so the blockout wasn’t reviewed."
            : "Review is skipped in the agent setup, so only CatKit’s automatic checks ran."}
        </p>
      )}
      {status === "unavailable" && review.reason && (
        <p className="chat-review-reason">{review.reason}</p>
      )}
      {shown.length > 0 && (
        <ol className="chat-review-defects" aria-label="Reviewer findings">
          {shown.map((defect, index) => (
            <li key={index}>{defect}</li>
          ))}
        </ol>
      )}
      {hidden.length > 0 && (
        <details className="chat-review-more">
          <summary>
            {hidden.length} more {hidden.length === 1 ? "finding" : "findings"}
          </summary>
          <ol className="chat-review-defects" start={shown.length + 1}>
            {hidden.map((defect, index) => (
              <li key={index}>{defect}</li>
            ))}
          </ol>
        </details>
      )}
      {review.consulted && (
        <p className="chat-review-consulted">Also looked at {review.consulted.join(", ")}</p>
      )}
      {review.images.length > 0 && (
        <div className="chat-review-images" aria-label="What the reviewer saw">
          {review.images.map((image, index) => (
            <ReviewImage
              key={image.path}
              packId={packId}
              image={image}
              onOpen={(button) => {
                trigger.current = button;
                setActive(index);
              }}
            />
          ))}
        </div>
      )}
      {active !== null && (
        <CaptureLightbox
          packId={packId}
          items={review.images}
          initialIndex={active}
          onClose={() => {
            setActive(null);
            requestAnimationFrame(() => trigger.current?.focus());
          }}
        />
      )}
    </>
  );
}

function ReviewVerdict({
  status,
  skipped,
}: {
  status: ReviewStatus;
  skipped?: boolean | undefined;
}) {
  const badge =
    status === "running" || status === "reviewed"
      ? undefined
      : skipped && status === "ready"
        ? { label: "Ready, unreviewed", Icon: Check }
        : verdicts[status];
  return (
    <span className="chat-review-verdict">
      {status === "running" ? (
        <>
          <LoaderCircle size={12} className="spin" aria-hidden="true" /> Reviewing
        </>
      ) : badge ? (
        <>
          <badge.Icon size={12} aria-hidden="true" /> {badge.label}
        </>
      ) : (
        "Reviewed"
      )}
    </span>
  );
}

function ReviewKind({ review }: { review: ReviewData }) {
  return (
    <span className="chat-preview-kind">
      <UserRoundSearch size={12} aria-hidden="true" />
      {review.mode === "blockout" ? "Blockout review" : "Ready review"}
      {review.reviewer && ` · ${review.reviewer}`}
    </span>
  );
}

const toneClass = (status: ReviewStatus) => (status === "reviewed" ? "done" : status);

/** Independent reviews stay visible outside the collapsed batch: verdict, findings and renders. */
/** The reviewed model's picture; it opens the model when the studio can. */
function ReviewThumbnail({ packId, model }: { packId: string; model: PackModel }) {
  const openModel = useOpenModel();
  const thumbnail = <ModelThumbnail packId={packId} model={model} className="chat-review-thumb" />;
  return openModel ? (
    <button
      type="button"
      className="chat-review-thumb-link"
      aria-label={`Open ${model.name}`}
      title={`Open ${model.name}`}
      onClick={() => openModel(model.id)}
    >
      {thumbnail}
    </button>
  ) : (
    thumbnail
  );
}

function ReviewCard({ tool, pack }: { tool: ToolPart; pack: Pack }) {
  const review = tool.review!;
  const status = reviewStatus(tool);
  const preview = toolPreview(tool, pack);
  const label = toolLabel(tool, pack);
  return (
    <section className={`chat-review ${toneClass(status)}`} aria-label={label}>
      <header className="chat-review-header">
        {preview?.kind === "model" ? (
          <ReviewThumbnail packId={pack.id} model={preview.model} />
        ) : (
          <span className="chat-review-thumb chat-review-icon">
            <UserRoundSearch size={18} aria-hidden="true" />
          </span>
        )}
        <div className="chat-review-title">
          <div className="chat-review-meta">
            <ReviewKind review={review} />
            <ReviewVerdict status={status} skipped={review.skipped} />
          </div>
          <strong>{label}</strong>
        </div>
      </header>
      <ReviewDetails review={review} status={status} packId={pack.id} />
    </section>
  );
}

const tileStates: Record<ReviewStatus, string> = {
  running: "reviewing",
  ready: "approved",
  revise: "needs changes",
  unavailable: "couldn't review",
  reviewed: "reviewed",
};

function TileBadge({ status, findings }: { status: ReviewStatus; findings: number }) {
  if (status === "running") return <LoaderCircle size={10} className="spin" aria-hidden="true" />;
  if (status === "ready") return <Check size={10} strokeWidth={3} aria-hidden="true" />;
  if (status === "revise") return <span aria-hidden="true">{findings || "!"}</span>;
  if (status === "unavailable") return <X size={10} strokeWidth={3} aria-hidden="true" />;
  return null;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Reviews of many models from one batch: a grid of their verdicts with one review open below. */
function ReviewBoard({ entries, pack }: { entries: ReviewEntry[]; pack: Pack }) {
  // undefined follows the default selection; null means the user closed it.
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  // Verdicts that arrive while the board is on screen cross-fade in; ones already
  // there when it mounted (such as a replayed chat) don't animate.
  const [mounted] = useState(() => new Map(entries.map((entry) => [entry.key, entry.status])));
  const counts = reviewCounts(entries);
  const running = counts.running > 0;
  const elapsed = reviewElapsedMs(entries);
  const noun = entries.every((entry) => entry.tool.review?.mode === "blockout")
    ? "blockouts"
    : "models";
  const title = `${running ? "Reviewing" : "Reviewed"} ${counts.total} ${noun}`;
  const meta = [
    reviewerLabels(entries).join(", "),
    elapsed !== undefined && formatDuration(elapsed),
  ]
    .filter(Boolean)
    .join(" · ");
  const selectedKey = picked === undefined ? defaultReviewSelection(entries) : picked;
  const selected = entries.find((entry) => entry.key === selectedKey);
  const others = entries.filter((entry) => entry.status === "revise" && entry !== selected);
  const otherFindings = others.reduce(
    (sum, entry) => sum + (entry.tool.review?.defects.length ?? 0),
    0,
  );
  const share = (count: number) => `${(count / counts.total) * 100}%`;
  return (
    <section className={`chat-review-board${running ? " running" : ""}`} aria-label={title}>
      <header className="chat-review-board-header">
        <span className="chat-review-board-title">
          {running ? (
            <LoaderCircle size={13} className="spin" aria-hidden="true" />
          ) : (
            <UserRoundSearch size={13} aria-hidden="true" />
          )}
          {title}
        </span>
        {meta && <span className="chat-review-board-meta">{meta}</span>}
      </header>
      <div className="chat-review-board-status">
        {counts.ready > 0 && (
          <span className="chat-review-chip ready">
            <Check size={11} strokeWidth={3} aria-hidden="true" />
            {counts.ready} {counts.skipped === counts.ready ? "ready, unreviewed" : "approved"}
          </span>
        )}
        {counts.revise > 0 && (
          <span className="chat-review-chip revise">
            <span className="chat-review-chip-mark" aria-hidden="true">
              !
            </span>
            {plural(counts.revise, "needs", "need")} changes
          </span>
        )}
        {counts.running > 0 && (
          <span className="chat-review-chip running">
            <LoaderCircle size={11} className="spin" aria-hidden="true" />
            {counts.running} reviewing
          </span>
        )}
        {counts.unavailable > 0 && (
          <span className="chat-review-chip unavailable">
            <X size={11} strokeWidth={3} aria-hidden="true" />
            {counts.unavailable} couldn't review
          </span>
        )}
      </div>
      <div className="chat-review-board-progress" aria-hidden="true">
        <span className="ready" style={{ width: share(counts.ready) }} />
        <span className="revise" style={{ width: share(counts.revise) }} />
        <span className="unavailable" style={{ width: share(counts.unavailable) }} />
      </div>
      {reviewRows(entries).map((row) => (
        <div
          className="chat-review-board-row"
          key={row.family ?? ""}
          role="group"
          aria-label={row.family ?? "Reviewed models"}
        >
          {row.family && <span className="chat-review-board-family">{row.family}</span>}
          <div className="chat-review-board-grid">
            {row.items.map(({ entry, label }) => {
              const preview = toolPreview(entry.tool, pack);
              const isSelected = entry === selected;
              const findings = entry.tool.review?.defects.length ?? 0;
              const carried = entry.tool.review?.carriedOver === true;
              const skipped = entry.tool.review?.skipped === true && entry.status === "ready";
              const state = [
                skipped ? "ready, unreviewed" : tileStates[entry.status],
                ...(entry.status === "revise" && findings
                  ? [plural(findings, "finding", "findings")]
                  : []),
                ...(carried ? ["carried over from its last review"] : []),
              ].join(", ");
              return (
                <button
                  key={entry.key}
                  type="button"
                  className={`chat-review-tile ${toneClass(entry.status)}${carried ? " carried" : ""}`}
                  aria-pressed={isSelected}
                  aria-label={`${entry.name}, ${state}`}
                  title={`${entry.name}: ${state}`}
                  onClick={() => setPicked(isSelected ? null : entry.key)}
                >
                  <span className="chat-review-tile-frame">
                    {preview?.kind === "model" ? (
                      <ModelThumbnail
                        packId={pack.id}
                        model={preview.model}
                        className="chat-review-tile-thumb"
                      />
                    ) : (
                      <span className="chat-review-tile-thumb chat-review-icon">
                        <UserRoundSearch size={16} aria-hidden="true" />
                      </span>
                    )}
                    <span
                      key={entry.status}
                      className="chat-review-tile-badge"
                      data-landed={mounted.get(entry.key) !== entry.status || undefined}
                    >
                      <TileBadge status={entry.status} findings={findings} />
                    </span>
                    {carried && (
                      <span className="chat-review-tile-carried" aria-hidden="true">
                        <History size={9} strokeWidth={2.5} />
                      </span>
                    )}
                  </span>
                  <span className="chat-review-tile-label">{label}</span>
                </button>
              );
            })}
          </div>
        </div>
      ))}
      {selected?.tool.review && (
        <div
          className={`chat-review-board-detail ${toneClass(selected.status)}`}
          role="group"
          aria-label={`${selected.name} review`}
        >
          <div className="chat-review-meta">
            <strong>{selected.name}</strong>
            <ReviewVerdict status={selected.status} skipped={selected.tool.review.skipped} />
          </div>
          <ReviewKind review={selected.tool.review} />
          <ReviewDetails
            key={selected.key}
            review={selected.tool.review}
            status={selected.status}
            packId={pack.id}
          />
        </div>
      )}
      {others.length > 0 && (
        <p className="chat-review-board-others">
          {selected ? "Also needs changes: " : "Needs changes: "}
          {others.map((entry, index) => (
            <span key={entry.key}>
              {index > 0 && ", "}
              <button type="button" onClick={() => setPicked(entry.key)}>
                {entry.name}
              </button>
            </span>
          ))}
          {otherFindings > 0 && ` · ${plural(otherFindings, "finding", "findings")}`}
        </p>
      )}
    </section>
  );
}

const digestModels = 10;

/** What a finished batch did and which models it touched, visible while it is folded. */
function ActivityDigestLine({ tools, pack }: { tools: readonly ToolPart[]; pack: Pack }) {
  // Once per change of the batch or the pack, not on every transcript render.
  const { verbs, models } = useMemo(() => activityDigest(tools, pack), [tools, pack]);
  if (!verbs.length && !models.length) return null;
  const shown = models.slice(0, digestModels);
  return (
    <div className="chat-activity-digest">
      {verbs.map(({ label, count }) => (
        <span key={label} className="chat-activity-chip">
          <b>{count}</b> {label}
        </span>
      ))}
      {shown.length > 0 && (
        <span
          className="chat-activity-models"
          role="img"
          aria-label={`Worked on ${models.map((model) => model.name).join(", ")}`}
          title={models.map((model) => model.name).join(", ")}
        >
          {shown.map((model) => (
            <ModelThumbnail key={model.id} packId={pack.id} model={model} />
          ))}
          {models.length > shown.length && <em>+{models.length - shown.length}</em>}
        </span>
      )}
    </div>
  );
}

/** Set while the open conversation's Blender job waits behind another conversation's. */
export const BlenderWaitContext = createContext<BlenderWait | null>(null);

const blenderTools = new Set([
  "blender_create_model",
  "blender_refine_model",
  "blender_inspect_model",
  "blender_query_model",
  "polyhaven_import_model",
]);

/** Eve's own lookup of a tool kept out of the tool list (`deferred: true`). */
const toolSearch = "eve__search";

function toolSearchLabel(tool: ToolPart): string {
  const verb = tool.state === "done" || tool.state === "failed" ? "Looked up" : "Looking up";
  return tool.subject ? `${verb} tools for “${tool.subject}”` : `${verb} tools`;
}

export function ToolActivity({ tools, pack }: { tools: readonly ToolPart[]; pack: Pack }) {
  const blenderWait = useContext(BlenderWaitContext);
  // A running Blender tool's row says it is queued rather than working.
  const labelOf = (tool: ToolPart) =>
    blenderWait && tool.state === "working" && blenderTools.has(tool.name)
      ? blenderWaitLabel(blenderWait)
      : tool.name === toolSearch
        ? toolSearchLabel(tool)
        : toolLabel(tool, pack);
  const { current, activeCount, failed, total } = summarizeActivity(tools);
  // The running turn shows its step list; a finished batch folds to one line. The user's
  // own toggle wins either way.
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? !!current;
  // The by-model list is only built while the batch is open.
  const entries = useMemo(() => (open ? activityByModel(tools, pack) : []), [open, tools, pack]);
  const steps = `${total} ${total === 1 ? "step" : "steps"}`;
  const label = current
    ? current.state === "waiting"
      ? `Awaiting approval for ${current.subject ?? "next step"}`
      : labelOf(current)
    : failed
      ? steps
      : `${steps} completed`;
  const reviews = modelReviewParts(tools);
  const board = reviewEntries(tools, pack);
  const sources = useMemo(() => sourcePacks(tools, pack), [tools, pack]);
  const made = tools.findLast(
    (tool) => tool.state === "done" && tool.artifact && producers.has(tool.name),
  );
  const preview = made && toolPreview(made, pack);
  // A review card already shows its model; skip the same model's preview.
  const showPreview =
    preview?.kind === "image" ||
    (preview?.kind === "model" && !reviews.some((tool) => tool.modelId === preview.model.id));
  return (
    <div className="chat-activity-group">
      <details
        className={`chat-activity${current?.state === "waiting" ? " waiting" : ""}${current ? " running" : ""}`}
        open={open}
        onToggle={(event) => {
          if (event.currentTarget.open !== open) setChosen(event.currentTarget.open);
        }}
      >
        <summary className="chat-activity-summary">
          <ChevronRight size={13} className="chat-activity-chevron" aria-hidden="true" />
          <span className={`chat-tool-icon${current ? "" : failed ? " failed" : " done"}`}>
            {current ? (
              <ToolIcon tool={current} />
            ) : (
              <ToolStateIcon state={failed ? "failed" : "done"} />
            )}
          </span>
          <span className="chat-activity-label">{label}</span>
          {current && <span className="chat-activity-count">{steps}</span>}
          {activeCount > 1 && <span className="chat-activity-count">{activeCount} active</span>}
          {failed > 0 && <span className="chat-activity-failed">{failed} failed</span>}
          {current && <ToolStatus state={current.state} />}
        </summary>
        {open && (
          <ol className="chat-activity-list" aria-label="Tool activity">
            {entries.map(({ key, model, run, tools: calls }) => {
              const last = calls.at(-1)!;
              const failedCalls = calls.filter((tool) => tool.state === "failed").length;
              if (run) {
                const verb = entryVerbs([last]);
                const names = [...new Set(run.map((item) => item.name))];
                const models = run.flatMap((item) => (item.model ? [item.model] : []));
                return (
                  <li key={key} className={`chat-tool ${last.state}`}>
                    {models.length ? (
                      <span className="chat-activity-models" aria-hidden="true">
                        {models.slice(0, 6).map((item) => (
                          <ModelThumbnail key={item.id} packId={pack.id} model={item} />
                        ))}
                      </span>
                    ) : (
                      <span className="chat-tool-icon">
                        <ToolIcon tool={last} />
                      </span>
                    )}
                    <span className="chat-activity-label" title={names.join(", ")}>
                      {last.name === toolSearch
                        ? `${run.length} tool lookups`
                        : `${verb.charAt(0).toUpperCase() + verb.slice(1)} ${run.length}`}
                      <small>
                        {names.length > 6
                          ? `${names.slice(0, 6).join(", ")} and ${names.length - 6} more`
                          : names.join(", ")}
                      </small>
                    </span>
                    <ToolStatus state={last.state} />
                    <ToolError tool={last} />
                  </li>
                );
              }
              return model && calls.length > 1 ? (
                <li key={key} className={`chat-tool ${last.state}`}>
                  <ToolVisual tool={last} pack={pack} />
                  <span className="chat-activity-label">
                    {model.name}
                    <small>
                      {entryVerbs(calls)}
                      {failedCalls ? ` · ${failedCalls} failed` : ""}
                    </small>
                  </span>
                  <ToolStatus state={last.state} />
                  <ToolError tool={last} />
                </li>
              ) : (
                <li key={key} className={`chat-tool ${last.state}`}>
                  <ToolVisual tool={last} pack={pack} />
                  <span className="chat-activity-label">
                    {labelOf(last)}
                    {fromOtherPack(last, pack) && (
                      <OtherPackName packId={fromOtherPack(last, pack)!} />
                    )}
                  </span>
                  <ToolStatus state={last.state} />
                  <ToolError tool={last} />
                </li>
              );
            })}
          </ol>
        )}
      </details>
      {sources.length > 0 && (
        <div className="chat-activity-digest" aria-label="Other packs used">
          {sources.map((source) => (
            <SourcePackChip key={source.packId} {...source} />
          ))}
        </div>
      )}
      {!current && !open && tools.length >= 3 && <ActivityDigestLine tools={tools} pack={pack} />}
      {showPreview && preview.kind === "image" && (
        <CapturePreview packId={pack.id} path={preview.path} label={preview.label}>
          {preview.label}
        </CapturePreview>
      )}
      {showPreview && preview.kind === "model" && (
        <ChatModelPreview
          packId={pack.id}
          model={preview.model}
          {...(preview.label ? { label: preview.label } : {})}
        />
      )}
      {board.length > 1 ? (
        <ReviewBoard entries={board} pack={pack} />
      ) : (
        reviews.map((tool) => <ReviewCard key={tool.callId} tool={tool} pack={pack} />)
      )}
    </div>
  );
}

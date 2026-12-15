import {
  compactionTokens,
  contextWindowTokens,
  threadCost,
  type ChatThread,
} from "@shared/chat-threads.ts";
import { formatUsd, isPlanBilled, stepCostUsd } from "@shared/model-pricing.ts";
import { conductorModelLabel } from "@shared/models.ts";
import { formatDuration, summarizeTurnTiming } from "@shared/run-timing.ts";
import { useState } from "react";
import { Popover } from "./popover.tsx";
import {
  contextClears,
  contextSeries,
  sparklinePoints,
  spendSegments,
  type ContextPoint,
  type SpendSegment,
} from "./usage-chart.ts";
import "./usage-popover.css";

const compact = (tokens: number) =>
  tokens >= 1_000_000
    ? `${(tokens / 1_000_000).toFixed(1)}M`
    : tokens >= 1000
      ? `${Math.round(tokens / 1000)}K`
      : String(tokens);

/** Context fill and spend for a thread: a small ring in the header, details on click. */
export function UsagePopover({ thread }: { thread: ChatThread }) {
  const lastTurn = thread.usageByTurn?.at(-1);
  const lastStep = lastTurn?.steps.at(-1);
  const contextTokens =
    lastStep?.inputTokens !== undefined
      ? lastStep.inputTokens + (lastStep.outputTokens ?? 0)
      : undefined;
  const models = Object.entries(thread.spend?.models ?? {});
  const images = thread.spend?.images;
  const models3d = thread.spend?.models3d;
  const cost = threadCost(thread.spend);
  const metered = cost.usd !== undefined;
  const total = cost.usd ?? 0;
  // Plan-billed usage at API prices, so a plan run's real compute is visible.
  const planApi = cost.planUsd ?? 0;
  // A thread whose only spend is a generation the user made by hand still shows it.
  if (contextTokens === undefined && !models.length && !images?.count && !models3d?.count)
    return null;

  const windowTokens = contextWindowTokens(lastStep?.modelId);
  const segments = spendSegments(thread.spend);
  const fill = contextTokens === undefined ? 0 : Math.min(1, contextTokens / windowTokens);
  const compactTokens = compactionTokens(lastStep?.modelId);
  const compactAt = compactTokens / windowTokens;
  const turnCosts = lastTurn?.steps.map((step) => step.costUsd ?? stepCostUsd(step.modelId, step));
  const turnCost = turnCosts?.every((cost) => cost !== undefined)
    ? turnCosts.reduce((sum, cost) => sum + cost!, 0)
    : undefined;
  const turnTiming = lastTurn && summarizeTurnTiming(lastTurn);
  const sum = (key: "inputTokens" | "outputTokens" | "cacheReadTokens") =>
    lastTurn?.steps.reduce((total, step) => total + (step[key] ?? 0), 0) ?? 0;

  return (
    <Popover
      label="Usage"
      className="usage-popover"
      trigger={({ ref, open, id, toggle }) => (
        <button
          ref={ref}
          type="button"
          className="usage-trigger"
          aria-expanded={open}
          aria-controls={id}
          aria-label={`Usage: context ${Math.round(fill * 100)}% full${metered ? `, ${formatUsd(total)} spent` : ""}`}
          onClick={toggle}
        >
          <ContextRing fill={fill} full={compactAt} />
          {metered && <span>{formatUsd(total)}</span>}
        </button>
      )}
    >
      {() => (
        <>
          <section>
            <div className="usage-row">
              <strong>Context</strong>
              <span>
                {contextTokens === undefined
                  ? "—"
                  : `${compact(contextTokens)} of ${compact(windowTokens)} · ${Math.round(fill * 100)}%`}
              </span>
            </div>
            <div className="usage-meter" aria-hidden="true">
              <span
                style={{ width: `${fill * 100}%` }}
                className={fill >= compactAt ? "full" : undefined}
              />
              <i style={{ left: `${compactAt * 100}%` }} />
            </div>
            <ContextSparkline points={contextSeries(thread.usageByTurn)} />

            <p>{`Older turns are summarized when the prompt reaches ${compact(compactTokens)}.`}</p>
          </section>
          {lastTurn && (
            <section>
              <div className="usage-row">
                <strong>Latest turn</strong>
                <span>{turnCost !== undefined ? formatUsd(turnCost) : null}</span>
              </div>
              <p>
                {sum("inputTokens").toLocaleString()} in · {sum("outputTokens").toLocaleString()}{" "}
                out
                {sum("cacheReadTokens") ? ` · ${compact(sum("cacheReadTokens"))} cached` : ""}
                {turnTiming ? ` · ${formatDuration(turnTiming.wallMs)}` : ""}
              </p>
            </section>
          )}
          <section>
            <div className="usage-row">
              <strong>This thread</strong>
              <span>{metered ? formatUsd(total) : null}</span>
            </div>
            <SpendBar segments={segments} />
            <ul>
              {models.map(([modelId, model]) => (
                <li key={modelId}>
                  <span>
                    <span className="usage-name">
                      <SpendSwatch segments={segments} id={modelId} />
                      {modelId === "unknown" ? "Earlier steps" : conductorModelLabel(modelId)}
                    </span>
                    <small>
                      {compact(model.inputTokens)} in · {compact(model.outputTokens)} out
                    </small>
                  </span>
                  <span>
                    {model.usd !== undefined
                      ? formatUsd(model.usd)
                      : model.apiUsd !== undefined
                        ? `≈ ${formatUsd(model.apiUsd)} API`
                        : isPlanBilled(modelId)
                          ? "Plan"
                          : null}
                  </span>
                </li>
              ))}
              {images?.count ? (
                <li>
                  <span>
                    <span className="usage-name">
                      <SpendSwatch segments={segments} id="images" />
                      Concept images
                    </span>
                    <small>{images.count} generated</small>
                  </span>
                  <span>{formatUsd(images.usd)}</span>
                </li>
              ) : null}
              {models3d?.count ? (
                <li>
                  <span>
                    <span className="usage-name">
                      <SpendSwatch segments={segments} id="models3d" />
                      3D models (Tripo)
                    </span>
                    <small>
                      {models3d.count} {models3d.count === 1 ? "task" : "tasks"} ·{" "}
                      {Math.round(models3d.credits * 100) / 100} credits
                    </small>
                  </span>
                  <span>{formatUsd(models3d.usd)}</span>
                </li>
              ) : null}
            </ul>
            {planApi > 0 && (
              <div className="usage-row">
                <span>Plan usage at API prices</span>
                <span>≈ {formatUsd(planApi)}</span>
              </div>
            )}
            <p>
              Estimated from list prices, including reviews and web research. Codex and OpenCode Go
              count toward their plans.
            </p>
          </section>
        </>
      )}
    </Popover>
  );
}

function ContextRing({ fill, full }: { fill: number; full: number }) {
  const radius = 6;
  const length = 2 * Math.PI * radius;
  return (
    <svg className="usage-ring" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r={radius} />
      <circle
        cx="8"
        cy="8"
        r={radius}
        className={fill >= full ? "full" : undefined}
        strokeDasharray={`${fill * length} ${length}`}
        transform="rotate(-90 8 8)"
      />
    </svg>
  );
}

const sparkWidth = 252;
const sparkHeight = 40;
const sparkTop = 12;
/** About how wide "cleared" prints at the micro size. */
const clearLabelWidth = 36;

/**
 * The clears that get the word "cleared": each label needs its own room, so clears close
 * together don't print theirs on top of each other. Every clear keeps its tick.
 */
export function labelledClears(
  clears: number[],
  coords: Array<[number, number]>,
  count: number,
): Set<number> {
  const labelled = new Set<number>();
  let free = -Infinity;
  for (const index of clears) {
    const x = coords[index]![0];
    const start = index > count * 0.8 ? x - 3 - clearLabelWidth : x + 3;
    if (start < free) continue;
    labelled.add(index);
    free = start + clearLabelWidth + 4;
  }
  return labelled;
}

/**
 * The prompt size at every step, so growth and clears are visible at a glance.
 * Hovering shows the step and its size.
 */
function ContextSparkline({ points }: { points: ContextPoint[] }) {
  const [hover, setHover] = useState<number | null>(null);
  if (points.length < 2) return null;
  const coords = sparklinePoints(points, sparkWidth, sparkHeight);
  const clears = contextClears(points);
  const labelled = labelledClears(clears, coords, points.length);
  const peak = points.reduce((best, point) => (point.tokens > best.tokens ? point : best));
  const shown = hover === null ? points.length - 1 : Math.min(hover, points.length - 1);
  const [hx, hy] = coords[shown];
  const label = `Step ${points[shown].step} · ${compact(points[shown].tokens)}`;
  return (
    <figure className="usage-spark">
      <svg
        width={sparkWidth}
        height={sparkTop + sparkHeight + 4}
        viewBox={`0 ${-sparkTop} ${sparkWidth} ${sparkTop + sparkHeight + 4}`}
        role="img"
        aria-label={`Prompt size over ${points.length} steps, peaking at ${compact(peak.tokens)}${clears.length ? `, cleared ${clears.length} times` : ""}`}
        onPointerMove={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          const x = ((event.clientX - box.left) / box.width) * sparkWidth;
          const index = Math.round((x / sparkWidth) * (points.length - 1));
          setHover(Math.min(points.length - 1, Math.max(0, index)));
        }}
        onPointerLeave={() => setHover(null)}
      >
        {clears.map((index) => (
          <g key={index} className="usage-spark-clear">
            <line x1={coords[index][0]} x2={coords[index][0]} y1={-2} y2={sparkHeight} />
            {labelled.has(index) && (
              <text
                x={coords[index][0] + (index > points.length * 0.8 ? -3 : 3)}
                y={-3}
                textAnchor={index > points.length * 0.8 ? "end" : "start"}
              >
                cleared
              </text>
            )}
          </g>
        ))}
        <polyline points={coords.map(([x, y]) => `${x},${y}`).join(" ")} />
        {hover !== null && (
          <line className="usage-spark-cursor" x1={hx} x2={hx} y1={0} y2={sparkHeight} />
        )}
        <circle cx={hx} cy={hy} r={3} />
      </svg>
      <figcaption>
        <span>
          {hover === null
            ? `${points.length} steps · peak ${compact(peak.tokens)}${clears.length > 1 ? ` · cleared ${clears.length} times` : ""}`
            : label}
        </span>
      </figcaption>
    </figure>
  );
}

const segmentClass = (segments: SpendSegment[], id: string) => {
  const index = segments.findIndex((segment) => segment.key === id);
  if (index < 0) return null;
  const segment = segments[index];
  return `usage-seg-${segment.key === "images" || segment.key === "models3d" ? segment.key : Math.min(index, 2)}${segment.estimate ? " estimate" : ""}`;
};

/** The thread's spend as one labelled bar; plan usage at API prices is hatched. */
function SpendBar({ segments }: { segments: SpendSegment[] }) {
  if (!segments.length) return null;
  return (
    <div className="usage-spend" aria-hidden="true">
      {segments.map((segment) => (
        <span
          key={segment.key}
          className={segmentClass(segments, segment.key) ?? undefined}
          style={{ flexGrow: segment.usd }}
          title={`${segment.label}: ${segment.estimate ? "≈ " : ""}${formatUsd(segment.usd)}${segment.estimate ? " at API prices" : ""}`}
        />
      ))}
    </div>
  );
}

function SpendSwatch({ segments, id }: { segments: SpendSegment[]; id: string }) {
  const className = segmentClass(segments, id);
  return className ? <i className={`usage-swatch ${className}`} aria-hidden="true" /> : null;
}

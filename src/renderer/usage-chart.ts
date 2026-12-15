import type { ThreadSpend, ThreadTurnUsage } from "@shared/chat-threads.ts";
import { conductorModelLabel } from "../shared/models.ts";

export type ContextPoint = { turn: number; step: number; tokens: number };

/** The prompt size of every recorded step, oldest first, for the context sparkline. */
export function contextSeries(turns: ThreadTurnUsage[] | undefined): ContextPoint[] {
  const points: ContextPoint[] = [];
  (turns ?? []).forEach((turn, turnIndex) => {
    for (const step of turn.steps) {
      if (step.inputTokens === undefined) continue;
      points.push({
        turn: turnIndex + 1,
        step: points.length + 1,
        tokens: step.inputTokens + (step.outputTokens ?? 0),
      });
    }
  });
  return points;
}

/**
 * Steps where the prompt shrank by more than `drop` of its previous size: where
 * Claude cleared old tool results or Eve summarized the conversation.
 */
export function contextClears(points: ContextPoint[], drop = 0.3): number[] {
  const clears: number[] = [];
  for (let index = 1; index < points.length; index += 1)
    if (points[index].tokens < points[index - 1].tokens * (1 - drop)) clears.push(index);
  return clears;
}

/** SVG polyline coordinates for the series inside a width × height box. */
export function sparklinePoints(
  points: ContextPoint[],
  width: number,
  height: number,
  max = Math.max(1, ...points.map((point) => point.tokens)),
): Array<[number, number]> {
  if (!points.length) return [];
  const step = points.length > 1 ? width / (points.length - 1) : 0;
  return points.map((point, index) => [
    points.length > 1 ? index * step : width,
    height - (Math.min(point.tokens, max) / max) * height,
  ]);
}

export type SpendSegment = {
  key: string;
  label: string;
  usd: number;
  /** Plan usage priced at API rates rather than money spent. */
  estimate: boolean;
};

/** The thread's spend split for the stacked bar, largest first, images last. */
export function spendSegments(spend: ThreadSpend | undefined): SpendSegment[] {
  const models: SpendSegment[] = Object.entries(spend?.models ?? {}).flatMap(([id, model]) => {
    const usd = model.usd ?? model.apiUsd;
    if (!usd) return [];
    return [
      {
        key: id,
        label: id === "unknown" ? "Earlier steps" : conductorModelLabel(id),
        usd,
        estimate: model.usd === undefined,
      },
    ];
  });
  models.sort((a, b) => b.usd - a.usd);
  if (spend?.images?.usd)
    models.push({
      key: "images",
      label: "Concept images",
      usd: spend.images.usd,
      estimate: false,
    });
  if (spend?.models3d?.usd)
    models.push({
      key: "models3d",
      label: "3D models (Tripo)",
      usd: spend.models3d.usd,
      estimate: false,
    });
  return models;
}

import type { PlaygroundCamera } from "./playground-agent.ts";

/** A point on the frozen view as fractions of its width and height, from the top left. */
export type AnnotationPoint = [number, number];
export type AnnotationTool = "rect" | "ellipse" | "arrow" | "text";

export const annotationColors = {
  red: "#ff3b30",
  yellow: "#ffd60a",
  blue: "#0a84ff",
  white: "#ffffff",
} as const;
export type AnnotationColor = keyof typeof annotationColors;

/** A scene instance or the viewed model, with the named parts the mark covers. */
export type AnnotationTarget = { instanceId?: string; name: string; parts: string[] };
export type AnnotationHit = { instanceId?: string; name: string; part: string } | null;

export interface AnnotationMark {
  id: string;
  tool: AnnotationTool;
  color: AnnotationColor;
  from: AnnotationPoint;
  /** The arrow tip or the opposite corner; equal to `from` for text. */
  to: AnnotationPoint;
  text?: string;
  /** What lay under the mark when it was drawn, most covered first. */
  targets?: AnnotationTarget[];
}

export type AnnotationView =
  | { kind: "scene"; sceneId: string; sceneName: string; camera: PlaygroundCamera | null }
  | { kind: "model"; modelId: string | null; modelName: string | null; revisionId: string | null };

/** A frozen view and its marks, attached to the next chat message. */
export interface AnnotationDraft {
  /** Base64 PNG of the view when annotation started. */
  image: string;
  /** The camera when frozen; marks only look through the live view while it matches. */
  cameraKey: string;
  view: AnnotationView;
  marks: AnnotationMark[];
}

export const maxAnnotationText = 300;

/**
 * Points to look through when deciding what a mark refers to. Boxes and circles
 * sample their inside; arrows sample around the tip. Notes sit beside what they
 * describe, so they refer to nothing on their own.
 */
export function annotationProbePoints(mark: AnnotationMark): AnnotationPoint[] {
  if (mark.tool === "text") return [];
  if (mark.tool === "arrow") {
    const [x, y] = mark.to;
    const near = 0.008;
    return [
      [x, y],
      [x - near, y],
      [x + near, y],
      [x, y - near],
      [x, y + near],
    ];
  }
  const [left, top, right, bottom] = annotationBox(mark);
  const points: AnnotationPoint[] = [];
  for (let column = 0; column < 5; column += 1) {
    for (let row = 0; row < 5; row += 1) {
      const u = (column + 0.5) / 5;
      const v = (row + 0.5) / 5;
      if (mark.tool === "ellipse" && (u - 0.5) ** 2 + (v - 0.5) ** 2 > 0.25) continue;
      points.push([left + u * (right - left), top + v * (bottom - top)]);
    }
  }
  return points;
}

/** Groups probe hits by object, most hits first. */
export function annotationTargets(hits: AnnotationHit[]): AnnotationTarget[] {
  const groups = new Map<
    string,
    { target: AnnotationTarget; hits: number; parts: Map<string, number> }
  >();
  for (const hit of hits) {
    if (!hit) continue;
    const key = hit.instanceId ?? hit.name;
    const group = groups.get(key) ?? {
      target: {
        ...(hit.instanceId ? { instanceId: hit.instanceId } : {}),
        name: hit.name,
        parts: [],
      },
      hits: 0,
      parts: new Map<string, number>(),
    };
    group.hits += 1;
    if (hit.part) group.parts.set(hit.part, (group.parts.get(hit.part) ?? 0) + 1);
    groups.set(key, group);
  }
  return [...groups.values()]
    .sort((a, b) => b.hits - a.hits)
    .slice(0, 4)
    .map(({ target, parts }) => ({
      ...target,
      parts: [...parts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
        .map(([part]) => part),
    }));
}

/** Left, top, right, bottom of a mark's box. */
export function annotationBox(mark: AnnotationMark): [number, number, number, number] {
  return [
    Math.min(mark.from[0], mark.to[0]),
    Math.min(mark.from[1], mark.to[1]),
    Math.max(mark.from[0], mark.to[0]),
    Math.max(mark.from[1], mark.to[1]),
  ];
}

const percent = (value: number) => Math.round(value * 1000) / 10;
const point = ([x, y]: AnnotationPoint) => [percent(x), percent(y)];

/** What the agent reads alongside the annotated image. Positions are percentages. */
export function annotationContext(image: string, view: AnnotationView, marks: AnnotationMark[]) {
  return {
    image,
    view,
    positions: "percent of the image width and height from the top left",
    marks: marks.map((mark, index) => ({
      mark: index + 1,
      kind: { rect: "box", ellipse: "circle", arrow: "arrow", text: "note" }[mark.tool],
      color: mark.color,
      ...(mark.text ? { text: mark.text.slice(0, maxAnnotationText) } : {}),
      ...(mark.tool === "arrow"
        ? { from: point(mark.from), to: point(mark.to) }
        : mark.tool === "text"
          ? { at: point(mark.from) }
          : { box: annotationBox(mark).map(percent) }),
      ...(mark.targets?.length ? { pointsAt: mark.targets } : {}),
    })),
  };
}

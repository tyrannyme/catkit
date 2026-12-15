import type { PlaygroundInput } from "./playground-agent.ts";
import type { FilmRequest, FilmResult } from "./scene-shots.ts";

/** What the headless renderer's page draws with, as it proved by drawing. */
export interface Drawing {
  backend: "WebGPU" | "WebGL2";
  vendor: string;
  architecture: string;
  software: boolean;
}

/** The page's commands with their arguments. Files are uploaded: a film's, and what returns nothing. */
export interface PageCommands {
  effects(request: import("./effects.ts").PreviewRequest): import("./effects.ts").PreviewResult;
  playground(input: PlaygroundInput): unknown;
  turnaround(packId: string, modelId: string, revisionId: string): void;
  showcase(packId: string, sceneId: string): void;
  film(request: FilmRequest): FilmResult;
}

export type PageReply = { ok: true; result?: unknown } | { ok: false; error: string };

/** What the page offers the engine, as `window.catkitHeadless`. */
export interface HeadlessPage {
  /** What this page really draws with; null when nothing works yet. */
  probe(): Promise<Drawing | null>;
  run<Name extends keyof PageCommands>(
    id: string,
    command: Name,
    given: Parameters<PageCommands[Name]>,
  ): Promise<PageReply>;
  cancel(id: string): void;
}

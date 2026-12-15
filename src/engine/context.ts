import { AsyncLocalStorage } from "node:async_hooks";
import type { OpenReview, ReviewCandidate, ReviewImage } from "../../agent/lib/ready-review.ts";
import type { MessageRoles } from "../shared/agent-setup.ts";
import type { PlaygroundInput } from "../shared/playground-agent.ts";
import type { FilmRequest } from "../shared/scene-shots.ts";
import type { Renderer } from "./renderer.ts";
import type { Conversation } from "./protocol.ts";

export interface BlenderConnection {
  host: string;
  port: number;
  /** The worker answers only commands that carry it: anything on this machine can reach its port. */
  token?: string;
}

/** Paid work as its provider's client sees it. What it leaves unsaid stays unsettled. */
export interface Charge {
  /** A request that may be charged leaves for the provider. */
  sent(): void;
  /** What one such request cost: 0 when it was refused or failed there. */
  cost(usd: number): void;
}

/**
 * What the engine gives the operation it is running. The tools under agent/ read it
 * here rather than as an argument, since Eve declares them.
 */
export interface Invocation {
  owner: string;
  /** The studio conversation that called, if one did. */
  conversation?: Conversation | undefined;
  /** The job a saved revision belongs to; null for a direct call. */
  jobId: string | null;
  signal: AbortSignal;
  /** Waits for a Blender worker and runs one command on it. `label` tells those behind what it is. */
  blender<T>(
    label: string,
    run: (connection: BlenderConnection, timeoutMs: number) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T>;
  /** Waits for a Blender's turn, for work that starts its own Blender process. */
  blenderTurn<T>(label: string, run: () => Promise<T>, signal?: AbortSignal): Promise<T>;
  /** Record one effect and return its frame strip and saved clip. */
  effects?(
    request: import("../shared/effects.ts").PreviewRequest,
  ): Promise<import("../shared/effects.ts").PreviewResult & { clip: string }>;
  /** Sends a playground command to whichever renderer is available. */
  playground(input: PlaygroundInput, signal?: AbortSignal): Promise<unknown>;
  /** Absent when nothing new is paid for. */
  charge?: Charge | undefined;
  /** Films a shot once the renderer is free, saying how far it is. */
  film(request: FilmRequest, signal?: AbortSignal): ReturnType<Renderer["film"]>;
  /** Notes a paid task the moment it exists, so it can be collected whatever happens next. */
  providerTask(id: string): void;
  /** Says how far work on several items is: `3 of 7: Daymark`. */
  progress(done: number, total: number, name: string): void;
  roles?: MessageRoles;
  /** Takes the renders to a reviewer outside CatKit, and returns the review's ID. */
  openReview?(review: OpenReview, candidates: ReviewCandidate[], images: ReviewImage[]): string;
}

const invocations = new AsyncLocalStorage<Invocation>();

export const currentInvocation = (): Invocation | undefined => invocations.getStore();

export const runInvocation = <T>(invocation: Invocation, run: () => T): T =>
  invocations.run(invocation, run);

import type { MessageRoles } from "../shared/agent-setup.ts";
import type { MentionedPack } from "../shared/chat-message.ts";
import type { ErrorInfo } from "../shared/errors.ts";

/**
 * What callers and the engine agree on, apart from the app's version and the library's
 * format. The app, MCP clients and the engine go on running while CatKit is updated, so an
 * older caller meets a newer engine, and one that is busy meets newer callers. The same
 * number means they may work together: a field only one of them has is refused by name.
 * Raise it when that isn't enough, as a field or a result means something else than before.
 * Callers of any version read `engine.json`, GET /health and POST /stop to find out, so what
 * those hold now has to stay.
 */
export const protocol = 1;

export type OperationKind = "read" | "write" | "blender" | "render" | "review" | "paid" | "build";

/** One operation as the command line and MCP clients see it. */
export interface OperationInfo {
  name: string;
  /** One line, for lists and searches. */
  summary: string;
  description: string;
  kind: OperationKind;
  inputSchema: JsonSchema;
  /** A short value for each field that takes JSON, by its name. */
  examples?: Record<string, unknown>;
  annotations: {
    readOnlyHint: boolean;
    destructiveHint?: boolean;
    openWorldHint?: boolean;
    idempotentHint?: boolean;
  };
  /** Shown to MCP clients up front; the rest are found with find_tools. */
  listed: boolean;
  /** The only fields shown up front, for a big input; find_tools has the others. */
  listedFields?: string[];
  /** Only a person decides this: an approval, a setting. Never offered over MCP. */
  person: boolean;
  cli: { path: string; positional: string[] };
}

export interface JsonSchema {
  type?: string | string[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  anyOf?: JsonSchema[];
  default?: unknown;
  [keyword: string]: unknown;
}

/** What the person last asked for, which a reviewer holds the models to. */
export interface PersonRequest {
  text: string;
  packId?: string;
  modelId?: string;
}

/**
 * The studio conversation a call comes from, as it stood when the call was made. Its
 * tools are the chat's own: whole results, in the pack the conversation may change,
 * with the models and the approvals the person chose for it.
 */
export interface Conversation {
  packId: string | null;
  threadId: string | null;
  /** The turn whose record the call's changes join. */
  turnId: string | null;
  /** Other packs its messages named, which it may read. */
  mentioned: MentionedPack[];
  roles: MessageRoles;
  request: PersonRequest | null;
  /** Whether the person approved this very call, rather than paid work ahead of time. */
  approved: boolean;
}

export interface CallRequest {
  input: Record<string, unknown>;
  /** Who is calling: fair turns, claims and records go by it. */
  owner: string;
  /** Relative paths in the input start here. */
  cwd: string;
  /** Seconds to wait for a job before its ID comes back instead, at most 45. */
  waitSeconds?: number | undefined;
  /** When the caller was asked, in epoch milliseconds, so the wait includes starting the engine. */
  askedAt?: number | undefined;
  conversation?: Conversation | undefined;
  /** The connection broke before the answer to this very call came: it isn't a new try. */
  resent?: boolean | undefined;
}

export interface ImageFile {
  path: string;
  mimeType: string;
}

/** An MCP reply goes into the caller's context whole, so pictures past this many bytes stay files. */
export const replyPictureBytes = 6 * 1024 * 1024;

export interface Result {
  data: unknown;
  /** Where a chat tool's result is, as JSON: with its images it can be megabytes. */
  file?: string;
  /** False when it ran and the answer is no, such as a blocked release. */
  passed?: boolean;
  images?: ImageFile[];
  /** What went wrong around work that is done, such as a record that couldn't be saved. */
  warning?: string;
}

export type JobState = "queued" | "running" | "done" | "failed" | "cancelled" | "interrupted";

/** A job that isn't done yet. */
export interface RunningJob {
  jobId: string;
  state: JobState;
  /** How many jobs go before it. */
  ahead: number;
  elapsed: number;
  /** How far work on several models is, such as "2 of 7: Daymark". */
  progress?: string;
}

export type Reply = (
  | { ok: true; result: Result; jobId?: string }
  /** The job goes on; get_job returns what this call would have. */
  | { ok: true; running: RunningJob }
  | { ok: false; error: ErrorInfo; jobId?: string }
) & {
  /** An earlier call had this requestId and input: this is its answer, and nothing ran again. */
  repeat?: true;
};

export interface BlenderState {
  state: "idle" | "running" | "external";
  workers: number;
  /** The port of a Blender someone else runs. */
  port?: number;
}

export interface Health {
  protocol: number;
  version: string;
  built: number;
  pid: number;
  library: string;
  jobs: number;
  blender: BlenderState;
}

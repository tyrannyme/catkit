import fs from "node:fs";
import type { ToolModelOutput } from "eve/tools";
import { z } from "zod";
import { objectSchema, withoutTupleItems } from "../../agent/lib/tool-schema.ts";
import { alreadyThere } from "../main/whole-file.ts";
import { CatkitError, errorInfo } from "../shared/errors.ts";
import type { BlenderPool } from "./blender-pool.ts";
import type { Claims, Target } from "./claims.ts";
import type { JobRecord, Jobs } from "./jobs.ts";
import type { PaidGate } from "./paid.ts";
import type { JsonSchema, OperationInfo, OperationKind } from "./protocol.ts";
import type { Renderer } from "./renderer.ts";
import type { Reviews } from "./reviews.ts";
import type { Scheduler, Turn } from "./scheduler.ts";
import type { Settings } from "./settings.ts";

/** What the engine shares with the operations it runs. */
export interface Services {
  library: string;
  userData: string;
  settings(): Settings;
  jobs: Jobs;
  claims: Claims;
  reviews: Reviews;
  paid: PaidGate;
  scheduler: Scheduler;
  blender: BlenderPool;
  renderer: Renderer;
  operations: Map<string, Operation>;
}

export interface Run {
  services: Services;
  owner: string;
  cwd: string;
  signal: AbortSignal;
  /** This run's place in line, for turns the operation takes itself. */
  turn: Turn;
  /** The absolute path of a file the caller named, from the caller's folder. */
  path(file: string): string;
  /** Where this run's images and other output files go, until a day after it ended. */
  folder: string;
  /** Says how far work on several items is, for whoever waits: `3 of 7: Daymark`. */
  progress(done: number, total: number, name: string): void;
  /** Runs another operation as part of this one, in the same job. */
  perform(operation: string, input: Record<string, unknown>): Promise<Output>;
}

export interface Output {
  data: unknown;
  /** False when it ran and the answer is no: a blocked release, a model to revise, failed checks. */
  passed?: boolean;
  /** PNG or JPEG bytes to save, or a file already on disk. */
  images?: ({ bytes: Uint8Array; mimeType: string } | { path: string })[] | undefined;
  /** Answer with this job's outcome instead. */
  job?: JobRecord;
}

/** An operation as the engine runs it, without what describes it to callers. */
export type Runnable = Pick<
  Operation,
  "name" | "kind" | "annotations" | "perOwner" | "targets" | "run"
>;

export interface Operation {
  name: string;
  summary: string;
  description: string;
  kind: OperationKind;
  input: z.ZodType;
  /** Where it sits in the command line, with the fields that need no flag there. */
  cli: { path: string; positional?: string[] };
  listed?: boolean;
  /** The fields a listing shows, where all of them are too many. */
  listedFields?: string[];
  person?: boolean;
  /** It is about whoever asks, as a claim is, so one client's answer is no other's. */
  perOwner?: boolean;
  /** Overrides what the kind implies. */
  annotations?: Partial<OperationInfo["annotations"]>;
  /** Field descriptions that replace the schema's own, by field name. */
  fields?: Record<string, string>;
  /** A short value for each field that takes JSON, which the command's help shows. */
  examples?: Record<string, unknown>;
  /** Fills in what the caller may leave out, before the input is checked. IDs are resolved. */
  prepare?(input: Record<string, unknown>): Record<string, unknown>;
  /** What it writes, when the input's top-level model and scene fields don't say. */
  targets?(input: Record<string, unknown>): Target[];
  run(input: never, run: Run): Output | Promise<Output>;
  /** The studio's tool it wraps, which the chat calls as it is. */
  tool?: AgentTool;
}

/** Declares an operation, with its input typed by its schema. */
export const operation = <Schema extends z.ZodType>(
  definition: Omit<Operation, "input" | "run"> & {
    input: Schema;
    run(input: z.infer<Schema>, run: Run): Output | Promise<Output>;
  },
): Operation => definition as Operation;

/** Metres to the millimetre, or finer for what is smaller than a hand. */
export const shortLength = (metres: number): number =>
  +metres.toFixed(Math.abs(metres) < 0.1 ? 5 : 3);

export function existingFile(file: string): string {
  if (fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return file;
  throw new CatkitError("not_found", `There is no file ${file}.`, "Check the path.");
}

/** Keeps a file that is already there, unless the caller said to replace it. */
export function refuseExisting(file: string, overwrite: boolean): void {
  if (!overwrite && fs.existsSync(file)) throw alreadyThere(file);
}

/** The part of an Eve tool the engine uses. */
export interface AgentTool {
  description: string;
  inputSchema: unknown;
  execute(input: never, context: never): unknown;
  toModelOutput?: ((output: never) => ToolModelOutput | PromiseLike<ToolModelOutput>) | undefined;
}

/** Text that is JSON goes on as data, so a program never has to parse a string in a string. */
function parsed(text: string): unknown {
  if (!/^[[{]/.test(text)) return text;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function toolOutput(tool: AgentTool, output: unknown): Promise<Output> {
  const model = await tool.toModelOutput?.(output as never);
  if (!model) return { data: typeof output === "string" ? parsed(output) : output };
  if (model.type === "text" || model.type === "error-text") return { data: parsed(model.value) };
  if (model.type !== "content") return { data: (model as { value: unknown }).value };
  const texts = model.value.flatMap((part) => (part.type === "text" ? [parsed(part.text)] : []));
  const images = model.value.flatMap((part) =>
    part.type !== "text" && part.data.type !== "url" && part.mediaType.startsWith("image/")
      ? [{ bytes: Buffer.from(part.data.data as string, "base64"), mimeType: part.mediaType }]
      : [],
  );
  return { data: texts.length === 1 ? texts[0] : texts, images };
}

/** The tools put their advice before what went wrong; here that is the message, the advice what's next. */
function causeFirst(error: unknown): unknown {
  if (!(error instanceof Error) || !(error.cause instanceof Error)) return error;
  const { message } = error.cause;
  if (!message || !error.message.endsWith(message)) return error;
  const { code, next, details } = errorInfo(error);
  const advice = error.message.slice(0, -message.length).trim();
  return new CatkitError(code, message, next ?? (advice || undefined), details, { cause: error });
}

/** Whether a build was saved with a model that fails its checks. */
export const failsChecks = (data: unknown): boolean =>
  (data as { checks?: { status?: string } } | undefined)?.checks?.status === "fail";

/** One of the agent's tools as an operation. */
export function agentTool(
  tool: AgentTool,
  {
    shape,
    extra = {},
    ...definition
  }: Omit<Operation, "input" | "run" | "description"> & {
    description?: string;
    /** Fields the studio's tool doesn't have, for `shape`. */
    extra?: z.ZodRawShape;
    /** What to keep of a result written for a longer conversation. */
    shape?(data: Record<string, unknown>, input: Record<string, unknown>): unknown;
  },
): Operation {
  const own = tool.inputSchema as z.ZodObject;
  const added = Object.keys(extra);
  const input: z.ZodType = added.length ? own.extend(extra) : own;
  const quotes = "userPrompt" in ((input as z.ZodObject).shape ?? {});
  return {
    description: tool.description,
    ...definition,
    tool,
    input,
    prepare(given) {
      const filled = definition.prepare?.(given) ?? given;
      // Only the studio has a user's message to quote; the model's note says as much here.
      return quotes && !filled.userPrompt
        ? { ...filled, userPrompt: String(filled.note ?? definition.summary) }
        : filled;
    },
    async run(input: Record<string, unknown>, { signal }) {
      const given = Object.fromEntries(
        Object.entries(input).filter(([field]) => !added.includes(field)),
      );
      const work = async () => tool.execute(given as never, { abortSignal: signal } as never);
      const output = await work().catch((error: unknown) => {
        throw causeFirst(error);
      });
      const { data, ...rest } = await toolOutput(tool, output);
      return {
        ...rest,
        ...(failsChecks(data) && { passed: false }),
        data: shape ? shape(data as Record<string, unknown>, input) : data,
      };
    },
  };
}

const runsAsJob = (kind: OperationKind) => kind !== "read" && kind !== "write";
export const isJob = (operation: Runnable): boolean => runsAsJob(operation.kind);
/** Jobs whose Blender time limit the caller may raise. */
export const usesBlender = ({ kind }: Runnable): boolean =>
  kind === "blender" || kind === "review" || kind === "build";

const waitField: JsonSchema = {
  type: "integer",
  description: "Up to 45 s (the default), then a jobId comes back instead.",
};
const timeoutField: JsonSchema = {
  type: "integer",
  description: "Limit for one Blender run, up to 600 (default 180).",
};

const isSchema = (value: unknown): value is JsonSchema =>
  typeof value === "object" && value !== null && Object.keys(value).length > 0;

/** A schema as callers read it: short, and without rules that names for IDs would break. */
function readable(schema: JsonSchema, fields: Record<string, string>, name?: string): JsonSchema {
  const options = schema.anyOf?.filter((option) => option.type !== "null");
  // Null is accepted where the studio's models must send every field; leaving it out is the same.
  if (schema.anyOf && options?.length === 1) {
    const { anyOf: _anyOf, ...rest } = schema;
    return readable({ ...options[0], ...rest }, fields, name);
  }
  const {
    $schema: _schema,
    format: _format,
    pattern,
    minLength: _minLength,
    maxLength: _maxLength,
    additionalProperties: others,
    ...kept
  } = schema;
  if (Array.isArray(kept.type) && kept.type.includes("null")) {
    const types = kept.type.filter((type) => type !== "null");
    kept.type = types.length === 1 ? types[0]! : types;
  }
  const unbounded = (key: string) => Math.abs(Number(kept[key])) === Number.MAX_SAFE_INTEGER;
  for (const key of ["minimum", "maximum"]) if (unbounded(key)) delete kept[key];
  if (kept.default === null || kept.default === false) delete kept.default;
  const description = name === undefined ? kept.description : (fields[name] ?? kept.description);
  return {
    ...kept,
    ...(description ? { description } : {}),
    ...(typeof pattern === "string" && !pattern.includes("a-f") && { pattern }),
    ...(kept.properties && {
      properties: Object.fromEntries(
        Object.entries(kept.properties)
          .filter(([key]) => key !== "userPrompt")
          .map(([key, value]) => [key, readable(value, fields, key)]),
      ),
    }),
    ...(kept.required && { required: kept.required.filter((key) => key !== "userPrompt") }),
    // What a map from names holds; "nothing else is allowed" goes without saying.
    ...(isSchema(others) && { additionalProperties: readable(others, fields) }),
    ...(kept.items && { items: readable(kept.items, fields) }),
    ...(options && { anyOf: options.map((option) => readable(option, fields)) }),
  };
}

const implied: Record<OperationKind, OperationInfo["annotations"]> = {
  read: { readOnlyHint: true, openWorldHint: false },
  // Writes keep the protocol's cautious default, destructive, unless they only add.
  write: { readOnlyHint: false, openWorldHint: false },
  blender: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  render: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  review: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  build: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  paid: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
};

/** The operation as the command line and MCP clients see it. */
export function describeOperation(operation: Operation): OperationInfo {
  const schema = readable(
    objectSchema(
      withoutTupleItems(
        z.toJSONSchema(operation.input, { io: "input", target: "draft-7" }),
      ) as JsonSchema,
    ) as JsonSchema,
    operation.fields ?? {},
  );
  const properties = {
    ...schema.properties,
    ...(usesBlender(operation) && { timeoutSeconds: timeoutField }),
    ...(isJob(operation) && { waitSeconds: waitField }),
  };
  return {
    name: operation.name,
    summary: operation.summary,
    description: operation.description,
    kind: operation.kind,
    inputSchema: { ...schema, type: "object", properties },
    ...(operation.examples && { examples: operation.examples }),
    annotations: { ...implied[operation.kind], ...operation.annotations },
    listed: operation.listed ?? false,
    ...(operation.listedFields && { listedFields: operation.listedFields }),
    person: operation.person ?? false,
    cli: { path: operation.cli.path, positional: operation.cli.positional ?? [] },
  };
}

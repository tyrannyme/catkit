import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { openLibrary } from "../main/library-format.ts";
import { getPack } from "../main/store.ts";
import { CatkitError, errorInfo } from "../shared/errors.ts";
import { decodeText } from "../shared/decode-text.ts";
import { nearest } from "../shared/nearest.ts";
import { createBlenderPool, type BlenderPool } from "./blender-pool.ts";
import { blendersFor, thisMachine } from "./blender-room.ts";
import { createClaims, type Target } from "./claims.ts";
import { runInvocation, type Charge, type Invocation } from "./context.ts";
import {
  createJobs,
  inputHash,
  type JobRecord,
  type RunningJob,
  type SavedRevision,
} from "./jobs.ts";
import { resolveNames } from "./names.ts";
import {
  isJob,
  usesBlender,
  type Operation,
  type Runnable,
  type Output,
  type Run,
  type Services,
} from "./operation.ts";
import { operations } from "./operations.ts";
import { chatOperations, studioOperations } from "./operations/studio.ts";
import { createPaidGate } from "./paid.ts";
import type {
  CallRequest,
  Conversation,
  ImageFile,
  JsonSchema,
  Reply,
  Result,
} from "./protocol.ts";
import {
  createRenderer,
  openStudio,
  plainPictures,
  tellStudio,
  type Renderer,
} from "./renderer.ts";
import { createReviews } from "./reviews.ts";
import { createScheduler, type Scheduler, type Turn } from "./scheduler.ts";
import { readSettings, rolesFor } from "./settings.ts";

/** Nobody's connection is held longer than this; after it the job's ID comes back. */
const longestWait = 45;
const defaultTimeout = 180;
const longestTimeout = 600;

export interface EngineEvent {
  type: "job" | "pack";
  [field: string]: unknown;
}

const ids = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];

/** The models and scenes an input names in its usual fields. */
function targetsOf(operation: Runnable, input: Record<string, unknown>): Target[] {
  if (operation.targets) return operation.targets(input);
  const models = [...ids([input.modelId]), ...ids(input.modelIds), ...ids(input.models)];
  return [
    ...models.map((id) => ({ kind: "model" as const, id })),
    ...ids([input.sceneId]).map((id) => ({ kind: "scene" as const, id })),
  ];
}

/** A file as the caller names it, from the caller's folder. */
const callerPath = (file: string, cwd: string) =>
  file.startsWith("~/") ? path.join(os.homedir(), file.slice(2)) : path.resolve(cwd, file);

/** The operation by this name, as the chat, the window or anyone else calls it. */
const known = (name: string): Runnable | undefined =>
  chatOperations.get(name) ??
  studioOperations.get(name) ??
  operations.find((item) => item.name === name);

const changesPack = (operation: Runnable) =>
  operation.annotations?.readOnlyHint !== true && operation.kind !== "read";

/** One job writes a model at a time; the next one starts from what the first saved. */
const locksFor = (operation: Runnable, input: Record<string, unknown>): string[] =>
  changesPack(operation) &&
  (operation.kind === "blender" || operation.kind === "paid") &&
  typeof input.modelId === "string"
    ? [`model:${input.modelId}`]
    : [];

/** What a job works on, for lists. */
function labelFor(input: Record<string, unknown>, targets: Target[]): string {
  if (typeof input.packId !== "string") return "";
  const pack = getPack(input.packId);
  const [first] = targets;
  if (targets.length > 1) return `${targets.length} ${first!.kind}s`;
  const named =
    first?.kind === "model"
      ? pack.models.find(({ id }) => id === first.id)
      : pack.scenes.find(({ id }) => id === first?.id);
  return named?.name ?? pack.name;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** The fields, such as models[0].size, that a schema left out because it doesn't know them. */
export function dropped(given: unknown, kept: unknown, at = ""): string[] {
  if (!isObject(given) || !isObject(kept) || Array.isArray(given) !== Array.isArray(kept))
    return [];
  return Object.entries(given).flatMap(([key, value]) => {
    const name = Array.isArray(given) ? `${at}[${key}]` : at ? `${at}.${key}` : key;
    if (key in kept) return dropped(value, (kept as Record<string, unknown>)[key], name);
    return value === null || value === undefined ? [] : [name];
  });
}

/** The fields an object in the input takes, by the path `dropped` gives for one it doesn't know. */
function fieldsBeside(schema: z.ZodType, lost: string): string[] {
  const steps = lost.match(/[^.[\]]+/g) ?? [];
  let here = [z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as JsonSchema];
  const branches = (node: JsonSchema): JsonSchema[] =>
    [node, ...[node.anyOf, node.oneOf, node.allOf].flat()].filter(isObject);
  for (const step of steps.slice(0, -1))
    here = here
      .flatMap(branches)
      .flatMap((node) =>
        [
          (node.properties as Record<string, JsonSchema> | undefined)?.[step],
          /^\d+$/.test(step) && (node.items as JsonSchema),
        ].filter((next): next is JsonSchema => isObject(next)),
      );
  return here.flatMap(branches).flatMap((node) => Object.keys(node.properties ?? {}));
}

/** The input as the operation's schema returns it, or what is wrong with it. */
function checked(
  operation: Pick<Operation, "name" | "input">,
  input: Record<string, unknown>,
  more = `find_tools { query: "${operation.name}" } describes its input.`,
): Record<string, unknown> {
  // A misspelt field would otherwise be dropped without a word.
  const { shape } = operation.input as Partial<z.ZodObject>;
  const known = Object.keys(shape ?? input);
  const unknown = Object.keys(input).filter((key) => !known.includes(key));
  if (unknown.length)
    throw new CatkitError(
      "bad_input",
      `${operation.name} has no ${unknown.join(", ")}. It takes ${known.filter((key) => key !== "userPrompt").join(", ") || "nothing"}.`,
      more,
    );
  const parsed = operation.input.safeParse(input);
  if (parsed.success) {
    const [lost] = dropped(input, parsed.data);
    if (!lost) return parsed.data as Record<string, unknown>;
    const fields = fieldsBeside(operation.input, lost);
    const takes = fields.length ? ` It takes ${[...new Set(fields)].join(", ")} there.` : "";
    throw new CatkitError("bad_input", `${operation.name} has no ${lost}.${takes}`, more);
  }
  throw new CatkitError("bad_input", `${operation.name}: ${z.prettifyError(parsed.error)}`, more);
}

/**
 * A script given as `@crate.py` is that file's text, so a client without a shell can keep
 * its code in files too. No Python is a single line that starts with @.
 */
function withCode(given: Record<string, unknown>, cwd: string): Record<string, unknown> {
  const read = (code: unknown) => {
    const name = typeof code === "string" && /^@([^@\n][^\n]*)$/.exec(code.trim())?.[1];
    if (!name) return code;
    const file = callerPath(name, cwd);
    if (!fs.existsSync(file))
      throw new CatkitError(
        "not_found",
        `There is no file ${file}.`,
        "Give a script's whole path after the @, or the code itself.",
      );
    return decodeText(fs.readFileSync(file));
  };
  const { code, models } = given;
  return {
    ...given,
    ...(code !== undefined && { code: read(code) }),
    ...(Array.isArray(models) && {
      models: models.map((item) =>
        isObject(item) && "code" in item ? { ...item, code: read(item.code) } : item,
      ),
    }),
  };
}

/** What a caller outside the studio means: names for IDs, and what it may leave out. */
function asked(operation: Operation, given: Record<string, unknown>): Record<string, unknown> {
  const named = resolveNames(given);
  return checked(operation, operation.prepare?.(named) ?? named);
}

const extensions: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

/** Images are handed over as files: whoever called can open them, and the reply stays small. */
function saveImages(images: NonNullable<Output["images"]>, folder: string): ImageFile[] {
  return images.map((image) => {
    if ("path" in image)
      return {
        path: image.path,
        mimeType: extensions[path.extname(image.path).toLowerCase()] ?? "image/png",
      };
    const name = createHash("sha256").update(image.bytes).digest("hex").slice(0, 12);
    const extension = Object.keys(extensions).find((key) => extensions[key] === image.mimeType);
    const file = path.join(folder, `${name}${extension ?? ".png"}`);
    fs.writeFileSync(file, image.bytes);
    return { path: file, mimeType: image.mimeType };
  });
}

/** The work itself is done: only this is missing from it. */
const notSaved = (what: string) => `${what} couldn't be saved. Is the disk full?`;

export interface EngineOptions {
  library: string;
  userData: string;
  /** A Blender someone else runs, by its port. */
  blenderPort?: number | undefined;
  renderer?: Renderer;
  blender?: (scheduler: Scheduler) => BlenderPool;
}

/** Runs the operations on one library: names, claims, jobs, turns, approvals and results. */
export function createEngine(options: EngineOptions) {
  const { library, userData } = options;
  // Where the store, the tools and the scripts they run find this library and its settings.
  process.env.CATKIT_DATA_DIR = library;
  process.env.CATKIT_SETTINGS_DIR = userData;
  const events = new EventEmitter<{ event: [EngineEvent] }>().setMaxListeners(0);
  const emit = (event: EngineEvent) => void events.emit("event", event);
  const { workers } = readSettings(userData).blender;
  const scheduler = createScheduler({ blender: workers ?? 1 });
  if (workers === null && !options.blenderPort && !options.blender)
    void thisMachine().then((machine) => scheduler.widen("blender", blendersFor(machine)));
  const jobs = createJobs({
    library,
    savedBy({ id, packId, operation: name }) {
      let saved: SavedRevision[];
      try {
        const { models } = packId ? getPack(packId) : { models: [] };
        saved = models.flatMap(({ id: modelId, revisions }) =>
          revisions
            .filter(({ jobId }) => jobId === id)
            .map(({ id: revisionId }) => ({ modelId, revisionId })),
        );
      } catch {
        return undefined;
      }
      const operation = known(name);
      // Only a version names the job that saved it. Anything else a job changed can't be told.
      const onlyVersions = operation && (!changesPack(operation) || operation.kind === "blender");
      return saved.length || onlyVersions ? saved : undefined;
    },
    onChange: ({ id, operation, label, owner, packId, state }) =>
      emit({ type: "job", jobId: id, operation, label, owner, packId, state }),
  });
  const services: Services = {
    library,
    userData,
    settings: () => readSettings(userData),
    jobs,
    claims: createClaims(library),
    reviews: createReviews(library),
    paid: createPaidGate(userData),
    scheduler,
    blender:
      options.blender?.(scheduler) ??
      createBlenderPool({ scheduler, external: options.blenderPort }),
    renderer: options.renderer ?? createRenderer({ studio: () => openStudio(library, userData) }),
    operations: new Map(operations.map((operation) => [operation.name, operation])),
  };
  const stopping = new AbortController();
  let calls = 0;
  let closed = false;
  let closing: Promise<void> | undefined;
  let lastUsed = Date.now();

  const find = (name: string): Operation => {
    const operation = services.operations.get(name);
    if (operation) return operation;
    const names = nearest(name, [...services.operations.keys()], (item) => item);
    throw new CatkitError(
      "bad_input",
      `There is no operation ${JSON.stringify(name)}. Nearest: ${names.join(", ")}.`,
      "Search them with find_tools.",
    );
  };

  async function run(
    operation: Runnable,
    input: Record<string, unknown>,
    caller: {
      owner: string;
      cwd: string;
      timeoutMs: number;
      conversation?: Conversation | undefined;
      job?: RunningJob;
      charge?: Charge | undefined;
    },
  ): Promise<Result & Pick<Output, "job">> {
    const { owner, cwd, timeoutMs, conversation, job, charge } = caller;
    const progress = (done: number, total: number, name: string) =>
      job?.progress(`${done} of ${total}: ${name}`);
    const signal = job?.signal ?? stopping.signal;
    const folder = job?.folder ?? path.join(library, "jobs", "shown");
    const turn: Turn = { owner, jobId: job?.id ?? null, signal, onStart: job?.started };
    // Waiting for a model someone else writes is still waiting.
    const { onStart: _onStart, ...waiting } = turn;
    const during = (extra?: AbortSignal, label?: string): Turn => ({
      ...turn,
      label,
      signal: extra ? AbortSignal.any([signal, extra]) : signal,
    });
    const { renderer } = services;
    let plain = false;
    const invocation: Invocation = {
      owner,
      conversation,
      jobId: job?.id ?? null,
      signal,
      blender: (label, work, extra) =>
        services.blender.run(during(extra, label), (connection) => work(connection, timeoutMs)),
      blenderTurn: (label, work, extra) => services.blender.turn(during(extra, label), work),
      effects: (request) =>
        scheduler.use("renderer", during(undefined), async () => {
          if (!renderer.effects) throw new Error("No effect renderer");
          const { video, result } = await renderer.effects(request, signal);
          fs.mkdirSync(folder, { recursive: true });
          const clip = path.join(
            folder,
            request.effect + (request.light ? "-light" : "-dark") + ".webm",
          );
          await fs.promises.writeFile(clip, video);
          return { ...result, clip };
        }),
      playground: (command, extra) =>
        scheduler.use("renderer", during(extra), async () => {
          const drawn = await renderer.playground(command, extra ?? signal);
          plain ||= renderer.plain;
          return drawn;
        }),
      charge,
      film: (request, extra) =>
        scheduler.use("renderer", during(extra), async () => {
          const film = await renderer.film(request, extra ?? signal, (done, total) =>
            progress(done, total, renderer.plain ? "frames, slowly without a GPU" : "frames"),
          );
          plain ||= renderer.plain;
          return film;
        }),
      providerTask: (id) => job?.providerTask(id),
      progress,
      roles: conversation?.roles ?? rolesFor(services.settings(), "agent"),
    };
    const context: Run = {
      services,
      owner,
      cwd,
      signal,
      turn,
      get folder() {
        fs.mkdirSync(folder, { recursive: true });
        return folder;
      },
      progress,
      path: (file) => callerPath(file, cwd),
      async perform(name, nested) {
        const inner = find(name);
        const given = checked(inner, inner.prepare?.(nested) ?? nested);
        return scheduler.useAll(locksFor(inner, given), waiting, async () =>
          inner.run(given as never, context),
        );
      },
    };
    const { images, ...output } = await runInvocation(invocation, () =>
      scheduler.useAll(locksFor(operation, input), waiting, async () =>
        operation.run(input as never, context),
      ),
    );
    if (changesPack(operation) && typeof input.packId === "string") {
      emit({ type: "pack", packId: input.packId, operation: operation.name });
      // A conversation hears of its own changes with the tool's result.
      if (!conversation)
        void tellStudio(userData, input.packId, operation.name).catch(() => undefined);
    }
    if (conversation && job) {
      try {
        const file = path.join(context.folder, "result.json");
        await fs.promises.writeFile(file, JSON.stringify(output.data) ?? "null");
        return { data: null, file };
      } catch (error) {
        // The work is done, so its result goes with the reply instead.
        console.error(`[catkit] Could not save the result of ${job.id}:`, error);
        return { data: output.data };
      }
    }
    const { data } = output;
    let shown: Pick<Result, "images" | "warning"> = {};
    try {
      if (images?.length) shown = { images: saveImages(images, context.folder) };
    } catch (error) {
      console.error(`[catkit] Could not save the pictures of ${operation.name}:`, error);
      shown = { warning: notSaved("Its pictures") };
    }
    return {
      ...output,
      ...(plain && isObject(data) ? { data: { ...data, pictures: plainPictures } } : {}),
      ...shown,
    };
  }

  const replyFor = (record: JobRecord): Reply => {
    const { id: jobId, state, result, error, progress } = record;
    const warning = [result?.warning, record.unsaved && notSaved("This job's record")]
      .filter(Boolean)
      .join(" ");
    if (state === "done")
      return { ok: true, jobId, result: { ...result!, ...(warning && { warning }) } };
    if (error) {
      const details = {
        ...error.details,
        ...(record.saved && { saved: record.saved }),
        ...(warning && { warning }),
      };
      return {
        ok: false,
        jobId,
        error: { ...error, ...(Object.keys(details).length && { details }) },
      };
    }
    const since = Date.parse(record.startedAt ?? record.createdAt);
    return {
      ok: true,
      running: {
        jobId,
        state,
        ahead: scheduler.ahead(jobId) ?? 0,
        elapsed: Math.round((Date.now() - since) / 1000),
        ...(progress && { progress }),
      },
    };
  };

  async function answer(name: string, request: CallRequest): Promise<Reply> {
    // A newer CatKit may have taken the library over since this engine started.
    openLibrary(library);
    const { conversation } = request;
    const chatTool = conversation && chatOperations.get(name);
    const operation: Runnable = chatTool ?? studioOperations.get(name) ?? find(name);
    const asJob = isJob(operation);
    const limited = usesBlender(operation) && !chatTool;
    // Fields of the call rather than of the operation, which may have its own by these names.
    const { requestId, waitSeconds, timeoutSeconds, ...fields } = request.input;
    const given: Record<string, unknown> = {
      ...(chatTool ? fields : withCode(fields, request.cwd)),
      ...(!asJob && waitSeconds !== undefined && { waitSeconds }),
      ...(!limited && timeoutSeconds !== undefined && { timeoutSeconds }),
    };
    const seconds = (value: unknown, most: number, otherwise: number) =>
      Math.min(Math.max(Number(value ?? otherwise) || 0, 0), most) * 1000;
    const waitMs = () =>
      Math.max(
        seconds(
          (asJob ? waitSeconds : undefined) ?? request.waitSeconds,
          longestWait,
          longestWait,
        ) -
          (Date.now() - (request.askedAt ?? Date.now())),
        0,
      );
    const { owner, cwd } = request;
    if (requestId !== undefined && (typeof requestId !== "string" || !requestId))
      throw new CatkitError("bad_input", "requestId takes a text of your own, such as build-1.");
    if (requestId) {
      const hash = inputHash([name, given]);
      const own = jobs.byRequest(owner, requestId);
      // One whose record is damaged has no input to compare, and must not run again unseen.
      if (own?.inputHash && own.inputHash !== hash)
        throw new CatkitError(
          "conflict",
          `requestId ${JSON.stringify(requestId)} was used for another request.`,
          "Use a new requestId for new work.",
        );
      // A chat's step, and a call whose connection broke, only ask what became of the first try.
      const stands = own && (conversation || request.resent || !jobs.cameToNothing(own));
      // A client that connects again has a new name, unless it was given one.
      const others = operation.perOwner || conversation ? [] : jobs.sameRequest(requestId, hash);
      const earlier = stands ? own : others.find((record) => !jobs.cameToNothing(record));
      if (earlier) {
        const reply = replyFor(await jobs.wait(earlier.id, waitMs()));
        return request.resent && earlier === own ? reply : { ...reply, repeat: true };
      }
    }
    // Eve has filled in and converted the chat's input, so it is checked again but not changed.
    if (chatTool)
      checked(
        chatTool,
        given,
        "The app and the engine that runs its tools are from different versions of CatKit: update both, then open the app again.",
      );
    const input = chatTool ? given : asked(operation as Operation, given);
    const packId = typeof input.packId === "string" ? input.packId : undefined;
    if (packId && changesPack(operation) && jobs.activeIn(packId)?.operation === "delete_pack")
      throw new CatkitError("busy", "This pack is being backed up for deletion.");
    const targets = changesPack(operation) ? targetsOf(operation, input) : [];
    if (packId && changesPack(operation)) services.claims.check(owner, packId, targets);
    const caller = {
      owner,
      cwd,
      conversation,
      timeoutMs: seconds(limited ? timeoutSeconds : undefined, longestTimeout, defaultTimeout),
    };
    // A write that names its request needs a record too, to answer a repeat with.
    if (asJob || (requestId && operation.kind !== "read")) {
      const modelIds = targets.filter(({ kind }) => kind === "model").map(({ id }) => id);
      const asked = {
        operation: name,
        label: labelFor(input, targets),
        owner,
        packId,
        modelIds,
        requestId,
        input: [name, given],
      };
      const { paid } = services.settings();
      const payment =
        operation.kind === "paid"
          ? services.paid.begin(name, input, { owner, paid, conversation })
          : undefined;
      const start = () =>
        jobs.start(asked, (job) => {
          // The others start when a Blender, or the renderer, is theirs.
          if (operation.kind === "paid" || operation.kind === "build") job.started();
          const work = () => run(operation, input, { ...caller, job, charge: payment?.charge });
          return payment ? payment.during(work) : work();
        });
      let record: JobRecord;
      try {
        record = start();
      } catch (error) {
        payment?.end();
        throw error;
      }
      return replyFor(await jobs.wait(record.id, waitMs()));
    }
    const { job, ...result } = await run(operation, input, caller);
    return job ? replyFor(job) : { ok: true, result };
  }

  return {
    library,
    jobs,
    events,
    get blender() {
      return services.blender.state();
    },
    /** True while work runs or a caller waits. */
    get busy(): boolean {
      return calls > 0 || jobs.active > 0;
    },
    get idleMs(): number {
      return this.busy ? 0 : Date.now() - lastUsed;
    },
    get closed(): boolean {
      return closed;
    },
    async call(name: string, request: CallRequest): Promise<Reply> {
      calls += 1;
      try {
        return await answer(name, request);
      } catch (error) {
        return { ok: false, error: errorInfo(error) };
      } finally {
        calls -= 1;
        lastUsed = Date.now();
      }
    },
    /** Takes no more calls, unless it is busy: checked and done in one step. */
    closeIfIdle(): boolean {
      if (!this.busy) closed = true;
      return closed;
    },
    close: (): Promise<void> =>
      (closing ??= (async () => {
        closed = true;
        stopping.abort(new CatkitError("interrupted", "CatKit's engine is stopping."));
        await jobs.close();
        services.blender.close();
        await services.renderer.close();
      })()),
  };
}

export type Engine = ReturnType<typeof createEngine>;

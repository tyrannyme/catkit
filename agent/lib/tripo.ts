import { currentInvocation } from "../../src/engine/context.ts";
import { creditsToUsd, readTripoBalance, tripoApiBase } from "../../src/shared/tripo.ts";
import { savedProviderSettings } from "./provider-settings.ts";

export { tripoApiBase };

/** The largest model CatKit downloads from Tripo; the store's own limit is 80 MB. */
export const maxTripoModelBytes = 80 * 1024 * 1024;
export const maxTripoImageBytes = 20 * 1024 * 1024;

/** An error whose message is safe to show: it never contains an API key. */
export class TripoError extends Error {
  readonly code: number | undefined;
  readonly status: number | undefined;
  /** Seconds Tripo asked us to wait, for rate and concurrency limits. */
  readonly retryAfter: number | undefined;
  constructor(
    message: string,
    details: { code?: number; status?: number; retryAfter?: number } = {},
  ) {
    super(redactKeys(message));
    this.name = "TripoError";
    this.code = details.code;
    this.status = details.status;
    this.retryAfter = details.retryAfter;
  }
}

/** A task that ended without a model: Tripo reports failures and cancellations as task states. */
export class TripoTaskError extends TripoError {
  readonly taskId: string;
  constructor(taskId: string, message: string, details: { code?: number } = {}) {
    super(message, details);
    this.name = "TripoTaskError";
    this.taskId = taskId;
  }
}

/** Waiting stopped, but the task may still finish at Tripo and be charged. */
export class TripoWaitStopped extends TripoError {
  readonly taskId: string;
  readonly reason: "timeout" | "cancelled";
  constructor(taskId: string, reason: "timeout" | "cancelled", message: string) {
    super(message);
    this.name = "TripoWaitStopped";
    this.taskId = taskId;
    this.reason = reason;
  }
}

/** Key patterns that must never reach a log, an error or a tool result. */
export function redactKeys(text: string): string {
  return text.replace(/tsk_[A-Za-z0-9_-]{6,}/g, "tsk_…");
}

export function tripoKey(): string {
  const key = [process.env.TRIPO_API_KEY, savedProviderSettings().tripoKey].find((item) =>
    item?.startsWith("tsk_"),
  );
  if (!key)
    throw new TripoError(
      "Configure Tripo in CatKit’s settings under Connections to generate 3D models.",
    );
  return key;
}

const retryable = new Set([429, 502, 503, 504]);

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(done, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    function done() {
      signal?.removeEventListener("abort", abort);
      resolve();
    }
    signal?.addEventListener("abort", abort, { once: true });
  });

type TripoEnvelope = {
  code?: number;
  data?: unknown;
  message?: string;
  suggestion?: string;
};

/** What a Tripo error code means for the agent: the cause and what to do next. */
function describeFailure(status: number, envelope: TripoEnvelope): string {
  const code = envelope.code;
  const detail = [envelope.message, envelope.suggestion].filter(Boolean).join(" ");
  if (status === 401 || code === 2 || code === 1002)
    return "Tripo rejected the configured API key. Update it in CatKit’s settings under Connections.";
  if (code === 2010)
    return "The Tripo account doesn’t have enough credits for this task. Ask the user to add credits at the Tripo console.";
  if (code === 2008)
    return "Tripo rejected the input under its content policy. Change the prompt or image; retrying the same input will fail again.";
  if (code === 2018)
    return "Tripo says the model is too complex for this operation. Reduce its triangle count first, for example with a face limit.";
  if (code === 2015) return "Tripo has deprecated this model version. Use a newer one.";
  if (code === 2000)
    return "Tripo’s concurrency limit for this kind of task is full. Wait for a running task to finish, then try again.";
  if (code === 1007 || status === 429)
    return "Tripo’s rate limit was reached. Wait a moment, then try again.";
  if (code === 1004) return `Tripo rejected a parameter${detail ? `: ${detail}` : "."}`;
  return detail || `Tripo returned HTTP ${status}.`;
}

type RequestOptions = {
  method?: "GET" | "POST" | "PUT";
  json?: unknown;
  form?: FormData;
  signal?: AbortSignal | undefined;
  timeoutMs?: number;
  /** Attempts for a GET; a POST is never repeated, since it would be charged twice. */
  attempts?: number;
};

/** Calls the API and returns the envelope's `data`. Throws TripoError, never with the key. */
export async function tripoApi(path: string, options: RequestOptions = {}): Promise<unknown> {
  const method = options.method ?? "GET";
  const attempts = method === "GET" ? (options.attempts ?? 3) : 1;
  const key = tripoKey();
  for (let attempt = 1; ; attempt++) {
    const timeout = AbortSignal.timeout(options.timeoutMs ?? 60_000);
    let response: Response;
    try {
      response = await fetch(`${tripoApiBase}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${key}`,
          Accept: "application/json",
          ...(options.json === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(options.json === undefined ? {} : { body: JSON.stringify(options.json) }),
        ...(options.form ? { body: options.form } : {}),
        signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
      });
    } catch (cause) {
      options.signal?.throwIfAborted();
      if (attempt < attempts) {
        await sleep(500 * 2 ** (attempt - 1), options.signal);
        continue;
      }
      throw new TripoError(
        `Could not reach Tripo: ${cause instanceof Error ? cause.message : String(cause)}`,
        { status: 0 },
      );
    }
    if (retryable.has(response.status) && attempt < attempts) {
      const header = response.headers.get("Retry-After");
      const wait = header === null ? Number.NaN : Number(header);
      await sleep(
        Math.min(
          Number.isFinite(wait) && wait >= 0 ? wait * 1000 : 500 * 2 ** (attempt - 1),
          10_000,
        ),
        options.signal,
      );
      continue;
    }
    const text = await response.text();
    let envelope: TripoEnvelope | undefined;
    try {
      envelope = JSON.parse(text) as TripoEnvelope;
    } catch {
      // Handled below.
    }
    if (!envelope || typeof envelope !== "object")
      throw new TripoError(
        response.ok
          ? "Tripo returned a response CatKit could not read."
          : `Tripo returned HTTP ${response.status}.`,
        { status: response.status },
      );
    const retryAfter = Number(response.headers.get("Retry-After"));
    if (!response.ok || (envelope.code !== undefined && envelope.code !== 0))
      throw new TripoError(describeFailure(response.status, envelope), {
        status: response.status,
        ...(typeof envelope.code === "number" ? { code: envelope.code } : {}),
        ...(Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfter } : {}),
      });
    return envelope.data;
  }
}

export type TripoTaskStatus = "queued" | "running" | "success" | "failed" | "cancelled" | "unknown";

export type TripoTask = {
  taskId: string;
  type: string;
  status: TripoTaskStatus;
  progress: number;
  /** URLs are signed and expire, so download them promptly. */
  modelUrl?: string;
  renderedImageUrl?: string;
  riggable?: boolean;
  rigType?: string;
  credits?: number;
  errorCode?: number;
  errorMessage?: string;
};

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const asString = (value: unknown) =>
  typeof value === "string" && value.trim() ? value : undefined;
const asNumber = (value: unknown) => {
  const number = typeof value === "string" ? Number(value) : value;
  return typeof number === "number" && Number.isFinite(number) ? number : undefined;
};

/** Reads a task, mapping the states Tripo calls banned and expired to failed. */
export function parseTripoTask(data: unknown, fallbackId = ""): TripoTask {
  const task = asRecord(data);
  if (!task) throw new TripoError("Tripo returned a task CatKit could not read.");
  const output = asRecord(task.output) ?? {};
  const status = String(task.status ?? "").toLowerCase();
  const credits = asNumber(task.credits_consumed);
  const progress = asNumber(task.progress);
  const code = asNumber(task.error_code);
  const modelUrl =
    asString(output.model_url) ?? asString(output.pbr_model_url) ?? asString(output.model);
  const renderedImageUrl = asString(output.rendered_image_url) ?? asString(output.rendered_image);
  const riggable = typeof output.riggable === "boolean" ? output.riggable : undefined;
  const rigType = asString(output.rig_type) ?? asString(output.topology);
  const message = asString(task.error_message) ?? asString(task.error_msg);
  return {
    taskId: asString(task.task_id) ?? fallbackId,
    type: asString(task.type) ?? "",
    status:
      status === "queued" || status === "running" || status === "success" || status === "cancelled"
        ? status
        : status === "failed" || status === "banned" || status === "expired"
          ? "failed"
          : "unknown",
    progress: progress === undefined ? 0 : Math.max(0, Math.min(100, Math.round(progress))),
    ...(modelUrl ? { modelUrl } : {}),
    ...(renderedImageUrl ? { renderedImageUrl } : {}),
    ...(riggable === undefined ? {} : { riggable }),
    ...(rigType ? { rigType } : {}),
    ...(credits === undefined ? {} : { credits }),
    ...(code === undefined ? {} : { errorCode: code }),
    ...(message ? { errorMessage: message } : {}),
  };
}

export async function getTripoTask(taskId: string, signal?: AbortSignal): Promise<TripoTask> {
  if (!/^[\w-]{8,80}$/.test(taskId)) throw new TripoError("That is not a Tripo task ID.");
  return parseTripoTask(await tripoApi(`/tasks/${taskId}`, { signal }), taskId);
}

/** Starts a task and returns its ID. Never retried: a repeated POST is charged again. */
export async function createTripoTask(
  route: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<string> {
  const charge = currentInvocation()?.charge;
  charge?.sent();
  const answer = await tripoApi(route, { method: "POST", json: body, signal }).catch(
    (cause: unknown) => {
      // Tripo refused it. Without an answer, or with a server's error, it may run and be charged.
      const { code, status = 0 } = cause as Partial<TripoError>;
      if (code !== undefined || (status >= 400 && status < 500)) charge?.cost(0);
      throw cause;
    },
  );
  const data = asRecord(answer);
  const taskId = asString(data?.task_id);
  if (!taskId) throw new TripoError("Tripo did not return a task ID.");
  currentInvocation()?.providerTask(taskId);
  return taskId;
}

/** Polling pace in milliseconds; tests shorten it. Tripo advises one to two seconds. */
export const tripoPolling = { intervalMs: 2000, maxIntervalMs: 5000 };

export type WaitOptions = {
  signal?: AbortSignal | undefined;
  timeoutMs?: number;
  intervalMs?: number;
  maxIntervalMs?: number;
  onProgress?: (task: TripoTask) => void;
};

/**
 * Polls until the task succeeds. Webhooks need a public URL, which a local app lacks.
 * Timing out or being cancelled stops the wait only: Tripo documents no way to cancel
 * a running task, so it may still finish and be charged, and can be collected by ID.
 */
export async function waitForTripoTask(
  taskId: string,
  options: WaitOptions = {},
): Promise<TripoTask> {
  const deadline = Date.now() + (options.timeoutMs ?? 10 * 60_000);
  let interval = options.intervalMs ?? tripoPolling.intervalMs;
  const max = options.maxIntervalMs ?? tripoPolling.maxIntervalMs;
  const stopped = (reason: "timeout" | "cancelled") =>
    new TripoWaitStopped(
      taskId,
      reason,
      `${reason === "timeout" ? "Stopped waiting" : "Cancelled"}, but Tripo task ${taskId} may still finish and be charged. Tripo has no cancel call, so collect it later with its task ID (collectTaskId) instead of generating again.`,
    );
  for (;;) {
    if (options.signal?.aborted) throw stopped("cancelled");
    let task: TripoTask;
    try {
      task = await getTripoTask(taskId, options.signal);
    } catch (cause) {
      if (options.signal?.aborted) throw stopped("cancelled");
      throw cause;
    }
    options.onProgress?.(task);
    const charge = currentInvocation()?.charge;
    if (task.status === "success") {
      if (task.credits !== undefined) charge?.cost(creditsToUsd(task.credits));
      return task;
    }
    if (task.status === "failed" || task.status === "cancelled") {
      charge?.cost(0);
      throw new TripoTaskError(
        taskId,
        task.status === "cancelled"
          ? `Tripo task ${taskId} was cancelled. No credits were charged.`
          : `Tripo task ${taskId} failed${task.errorMessage ? `: ${task.errorMessage}` : task.errorCode ? ` (error ${task.errorCode})` : ""}. Tripo does not charge failed tasks.`,
        task.errorCode === undefined ? {} : { code: task.errorCode },
      );
    }
    if (Date.now() + interval > deadline) throw stopped("timeout");
    try {
      await sleep(interval, options.signal);
    } catch {
      throw stopped("cancelled");
    }
    interval = Math.min(interval * 1.5, max);
  }
}

export async function tripoBalance(signal?: AbortSignal) {
  const balance = readTripoBalance(await tripoApi("/account/balance", { signal }));
  if (!balance) throw new TripoError("Tripo returned a balance CatKit could not read.");
  return balance;
}

/** The format a downloaded model is in, from its first bytes. */
export function sniffModelFormat(bytes: Uint8Array): "glb" | "fbx" | "gltf-json" | "unknown" {
  const head = Buffer.from(bytes.subarray(0, 24)).toString("latin1");
  if (head.startsWith("glTF")) return "glb";
  if (head.startsWith("Kaydara FBX Binary")) return "fbx";
  if (head.trimStart().startsWith("{")) return "gltf-json";
  return "unknown";
}

/**
 * Downloads a result URL. They are signed, short-lived and public, so no API key is
 * sent; only https is followed, and the size is capped while streaming.
 */
export async function downloadTripoFile(
  url: string,
  options: { maxBytes: number; signal?: AbortSignal | undefined; timeoutMs?: number },
): Promise<Buffer> {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    throw new TripoError("Tripo returned a result link CatKit could not read.");
  }
  if (target.protocol !== "https:")
    throw new TripoError(
      "Tripo returned a result link that is not https, so CatKit did not download it.",
    );
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 180_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const limit = `${Math.round(options.maxBytes / (1024 * 1024))} MB`;
  let response: Response;
  try {
    response = await fetch(target, { signal, headers: { Accept: "*/*" } });
  } catch (cause) {
    options.signal?.throwIfAborted();
    throw new TripoError(
      `Could not download Tripo’s result: ${cause instanceof Error ? cause.message : String(cause)}. The link may have expired; collect the task again by its ID.`,
    );
  }
  if (!response.ok)
    throw new TripoError(
      `Downloading Tripo’s result failed with HTTP ${response.status}. Result links expire; collect the task again by its ID.`,
    );
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > options.maxBytes)
    throw new TripoError(`Tripo’s result is larger than ${limit}, so CatKit did not download it.`);
  if (!response.body) throw new TripoError("Tripo’s result was empty.");
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > options.maxBytes) {
        await reader.cancel();
        throw new TripoError(
          `Tripo’s result is larger than ${limit}, so CatKit stopped downloading it.`,
        );
      }
      chunks.push(value);
    }
  } catch (cause) {
    if (cause instanceof TripoError) throw cause;
    options.signal?.throwIfAborted();
    throw new TripoError(
      `The download from Tripo was interrupted: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }
  if (!total) throw new TripoError("Tripo’s result was empty.");
  return Buffer.concat(chunks);
}

const uploadTypes: Record<string, string> = {
  png: "image/png",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  glb: "model/gltf-binary",
};

/**
 * Uploads an image or GLB and returns the file token for a task's `input`.
 * PNG, JPEG and GLB up to 50 MB use the plain upload; anything else (WebP) uses a
 * presigned PUT to storage, which carries no API key.
 */
export async function uploadTripoFile(
  bytes: Buffer,
  format: "png" | "jpeg" | "webp" | "glb",
  signal?: AbortSignal,
): Promise<string> {
  const limit = format === "glb" ? 150 * 1024 * 1024 : maxTripoImageBytes;
  if (bytes.length > limit)
    throw new TripoError(
      `Tripo accepts ${format === "glb" ? "models" : "images"} up to ${limit / (1024 * 1024)} MB.`,
    );
  if (uploadTypes[format] && bytes.length <= 50 * 1024 * 1024) {
    const form = new FormData();
    form.set(
      "file",
      new Blob([new Uint8Array(bytes)], { type: uploadTypes[format] }),
      `upload.${format}`,
    );
    const data = asRecord(
      await tripoApi("/files", { method: "POST", form, signal, timeoutMs: 120_000 }),
    );
    const token = asString(data?.file_token);
    if (!token) throw new TripoError("Tripo did not return a file token for the upload.");
    return token;
  }
  const presign = asRecord(
    await tripoApi("/files/presign", { method: "POST", json: { format }, signal }),
  );
  const url = asString(presign?.presigned_url);
  const token = asString(presign?.file_token);
  if (!url || !token || !url.startsWith("https://"))
    throw new TripoError("Tripo did not return a usable upload link.");
  const timeout = AbortSignal.timeout(120_000);
  const put = await fetch(url, {
    method: "PUT",
    headers: { "Content-Type": `image/${format}` },
    body: new Uint8Array(bytes),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  }).catch((cause: unknown) => {
    signal?.throwIfAborted();
    throw new TripoError(
      `Uploading to Tripo failed: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  });
  if (!put.ok) throw new TripoError(`Uploading to Tripo failed with HTTP ${put.status}.`);
  return token;
}

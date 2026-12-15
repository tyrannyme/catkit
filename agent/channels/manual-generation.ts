import { defineChannel, GET, POST } from "eve/channels";
import type { GenerationJob } from "../../src/shared/generation-jobs.ts";
import type { Reply } from "../../src/engine/protocol.ts";
import { askEngine, engineInUse, errorText } from "../lib/engine-call.ts";

const headers = { "cache-control": "no-store" };
/** The window asks as soon as it opens a pack, which doesn't need an engine. */
const noGenerations: Reply = { ok: true, result: { data: [] } };

/** Answers the window with what the engine says of the generations the person started. */
async function answer(
  request: Request,
  operation: string,
  input: () => object | Promise<object>,
  body: (data: never) => object | undefined,
): Promise<Response> {
  const token = process.env.CATKIT_EVE_TOKEN;
  if (!token || request.headers.get("authorization") !== `Bearer ${token}`)
    return Response.json({ error: "Unauthorized." }, { status: 401 });
  try {
    const reply =
      operation === "list_generations" && !(await engineInUse())
        ? noGenerations
        : await askEngine(operation, await input(), "the person");
    if (!reply.ok) return Response.json({ error: errorText(reply.error) }, { status: 400 });
    const shown = "result" in reply && body(reply.result.data as never);
    return shown
      ? Response.json(shown, { headers })
      : Response.json({ error: "No such generation." }, { status: 404 });
  } catch (cause) {
    const error = cause instanceof Error ? cause.message : "The request failed.";
    return Response.json({ error }, { status: 400 });
  }
}

const start = (kind: "image" | "model") => (request: Request) =>
  answer(
    request,
    "start_generation",
    async () => ({ kind, request: await request.json() }),
    (job: GenerationJob) => ({ job }),
  );

/**
 * Generations the user starts directly, outside any conversation. The window posts a request
 * and polls the job; the engine runs it and has the keys. See manual-generations.ts.
 */
export default defineChannel({
  cors: true,
  routes: [
    POST("/catkit/v1/generations/image", start("image")),
    POST("/catkit/v1/generations/model", start("model")),
    GET("/catkit/v1/generations", (request) =>
      answer(
        request,
        "list_generations",
        () => {
          const packId = new URL(request.url).searchParams.get("packId");
          return packId ? { packId } : {};
        },
        (jobs: GenerationJob[]) => ({ jobs }),
      ),
    ),
    GET("/catkit/v1/generations/:jobId", (request, { params }) =>
      answer(
        request,
        "list_generations",
        () => ({}),
        (jobs: GenerationJob[]) => {
          const job = jobs.find(({ id }) => id === params.jobId);
          return job && { job };
        },
      ),
    ),
    POST("/catkit/v1/generations/:jobId/cancel", (request, { params }) =>
      answer(
        request,
        "cancel_generation",
        () => ({ id: params.jobId ?? "" }),
        (job: GenerationJob | null) => (job ? { job } : undefined),
      ),
    ),
  ],
});

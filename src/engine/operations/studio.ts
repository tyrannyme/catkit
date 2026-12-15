import { z } from "zod";
import {
  cancelJob,
  imageJobInput,
  jobEnded,
  listJobs,
  modelJobInput,
  startImageJob,
  startModelJob,
} from "../../../agent/lib/manual-generations.ts";
import planModels from "../../../agent/tools/plan_models.ts";
import prepareRelease from "../../../agent/tools/prepare_release.ts";
import removePackNote from "../../../agent/tools/remove_pack_note.ts";
import review from "../../../agent/tools/review.ts";
import savePackNote from "../../../agent/tools/save_pack_note.ts";
import saveStyle from "../../../agent/tools/save_style.ts";
import { CatkitError } from "../../shared/errors.ts";
import { currentInvocation, runInvocation } from "../context.ts";
import { operation, type Operation, type Runnable } from "../operation.ts";
import { toolOperations } from "./agent-tools.ts";

type ChatTool = Omit<Runnable, "run"> & Pick<Operation, "tool">;

/** The chat's tools that outside agents get in another form. */
const ownForm: ChatTool[] = [
  { name: "plan_models", kind: "write", targets: () => [], tool: planModels },
  { name: "prepare_release", kind: "read", tool: prepareRelease },
  { name: "remove_pack_note", kind: "write", tool: removePackNote },
  { name: "review", kind: "review", tool: review },
  { name: "save_pack_note", kind: "write", tool: savePackNote },
  { name: "save_style", kind: "write", tool: saveStyle },
];

/**
 * The tools as the studio's chat calls them, with the whole result. Eve has checked their
 * input by its own copy of `input`, which is another one when the app's version is.
 */
export const chatOperations: ReadonlyMap<string, Runnable & Pick<Operation, "input">> = new Map(
  [...toolOperations, ...ownForm].flatMap(({ name, kind, annotations, targets, tool }) =>
    tool
      ? [
          [
            name,
            {
              name,
              kind,
              ...(annotations && { annotations }),
              ...(targets && { targets }),
              input: tool.inputSchema as Operation["input"],
              run: async (input: never, { signal }) => ({
                data: await tool.execute(input, { abortSignal: signal } as never),
              }),
            } satisfies Runnable & Pick<Operation, "input">,
          ] as const,
        ]
      : [],
  ),
);

const unlisted = { summary: "", description: "", cli: { path: "" } };

/** What the studio's window asks for besides: generations the person starts, and a chat's place in line, and whether it must ask. */
export const studioOperations: ReadonlyMap<string, Operation> = new Map(
  [
    operation({
      ...unlisted,
      name: "blender_place",
      kind: "read",
      input: z.object({}),
      run: (_input, { services, owner }) => ({ data: services.scheduler.place("blender", owner) }),
    }),
    operation({
      ...unlisted,
      name: "paid_asks",
      kind: "read",
      input: z.object({ operation: z.string(), input: z.looseObject({}) }),
      run: ({ operation, input }, { services }) => ({
        data: { why: services.paid.asksFor(operation, input, services.settings().paid) },
      }),
    }),
    operation({
      ...unlisted,
      name: "list_generations",
      kind: "read",
      input: z.object({ packId: z.string().optional() }),
      run: ({ packId }) => ({ data: listJobs(packId) }),
    }),
    operation({
      ...unlisted,
      name: "cancel_generation",
      kind: "write",
      input: z.object({ id: z.string() }),
      run: ({ id }) => ({ data: cancelJob(id) ?? null }),
    }),
    operation({
      ...unlisted,
      name: "start_generation",
      kind: "write",
      input: z.object({ kind: z.enum(["image", "model"]), request: z.looseObject({}) }),
      run({ kind, request }, { services, owner }) {
        const image = kind === "image";
        const name = image ? "generate_reference_image" : "generate_3d_model";
        const { success, error } = (image ? imageJobInput : modelJobInput).safeParse(request);
        if (!success) {
          const problems = error.issues.map(
            ({ path, message }) => `${path.join(".") || "request"} ${message}`,
          );
          throw new CatkitError("bad_input", `Check the request: ${problems.join("; ")}`);
        }
        // The person pressed the button that names the price.
        const payment = services.paid.begin(name, request, {
          owner,
          paid: services.settings().paid,
          conversation: { approved: true },
        });
        let generation: ReturnType<typeof startImageJob> | undefined;
        try {
          generation = runInvocation({ ...currentInvocation()!, charge: payment?.charge }, () =>
            (image ? startImageJob : startModelJob)(request as never),
          );
          // A job too, so the engine doesn't stop under it and others see what it works on.
          const { id, label, packId } = generation;
          services.jobs.start(
            { operation: name, label, owner, packId, input: request },
            async (job) => {
              job.started();
              job.signal.addEventListener("abort", () => cancelJob(id), { once: true });
              const ended = () => jobEnded(id);
              return payment ? payment.during(ended) : ended();
            },
          );
        } catch (error) {
          // Nothing was sent yet.
          if (generation) cancelJob(generation.id);
          payment?.end();
          throw error;
        }
        return { data: generation };
      },
    }),
  ].map((item) => [item.name, item]),
);

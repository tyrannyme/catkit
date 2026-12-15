/**
 * Runs the real agent (its instructions, skills, tool schemas and model) against
 * stubbed tools and grades which tools it calls and with what arguments. Nothing
 * runs in Blender, nothing is generated and nothing is paid for beyond the model's
 * own tokens. Start it with `pnpm eval:tool-use`, which
 * starts the agent on a scratch data folder and allows stubs on it.
 *
 * Each case sends one message `CATKIT_EVAL_SAMPLES` times (3 by default), each in
 * its own session, and fails when half or more of the samples fail. The model is
 * `CATKIT_EVAL_MODEL`, GPT-6 Luna by default.
 */
import fs from "node:fs";
import path from "node:path";
import { defineEval, type ToolStub } from "eve/evals";
import { satisfies } from "eve/evals/expect";
import { createPack, savePackNote } from "../../src/main/store.ts";
import { eveMessageBody } from "../../src/shared/chat-message.ts";
import { conductorModelId } from "../../src/shared/models.ts";
import { packHeader } from "../../src/shared/pack-notes.ts";
import { casePasses, skillLoads, toolUses, trace, type Sample } from "./grading.ts";

export type CaseKind =
  /** A known failure the model-facing text must prevent. */
  | "bad"
  /** Behavior the text already gets right and must keep getting right. */
  | "guard"
  /** Ordinary work that must not be caught by a rule meant for something else. */
  | "control";

export type ToolUseCase = {
  /** The case's name in results; the file name without `.eval.ts`. */
  id: string;
  kind: CaseKind;
  /** What the case checks, in a sentence. */
  description: string;
  /** What the user types. */
  prompt: string;
  /** The pack's name, and the thread's pinned scope. */
  pack: string;
  scope?: { kind: "model"; itemId: string; name: string };
  /** Notes the pack already has, which the agent recalls at the start of every turn. */
  notes?: Array<{ title: string; text: string }>;
  /** What the case's tools return. Every other tool is unavailable. */
  stubs: (packId: string) => ToolStub[];
  /** The ways the sample went wrong; empty when it passed. */
  grade: (sample: Sample) => string[];
  timeoutMs?: number;
};

const samples = Math.max(1, Number.parseInt(process.env.CATKIT_EVAL_SAMPLES ?? "3", 10) || 3);

// Tools the agent may call for real: they read or keep only this session's own state.
const realTools = new Set(["todo", "ask_question", "chat_date", "chat_zoom"]);

/** Every other tool answers that it is unavailable, so none reaches Blender, the web or a paid service. */
function unavailable(stubs: readonly ToolStub[]): ToolStub[] {
  const stubbed = new Set(stubs.map((stub) => stub.tool));
  return fs
    .readdirSync(path.join(process.env.CATKIT_APP_ROOT ?? process.cwd(), "agent", "tools"))
    .filter((file) => file.endsWith(".ts"))
    .map((file) => file.slice(0, -3))
    .filter((tool) => !stubbed.has(tool) && !realTools.has(tool))
    .map((tool) =>
      fail(`unavailable-${tool}`, tool, `${tool} is not available in this evaluation.`),
    );
}

/** Properties an argument must have for a stub to answer, as JSON Schema constraints. */
type Match = NonNullable<Extract<ToolStub, { match?: unknown }>["match"]>;

/** A stub that answers a tool with `response`, to the calls that satisfy `match`. */
export function reply(id: string, tool: string, response: unknown, match?: Match): ToolStub {
  return {
    id,
    tool,
    ...(match ? { match } : {}),
    // Through JSON, so what the model reads is exactly what the stub holds.
    outcome: { response: JSON.parse(JSON.stringify(response)) },
  };
}

/** A stub that makes a tool fail with `message`, to the calls that satisfy `match`. */
export function fail(id: string, tool: string, message: string, match?: Match): ToolStub {
  return { id, tool, ...(match ? { match } : {}), outcome: { throw: { message } } };
}

type Outcome = { problems: string[]; calls: string; error?: string };

/** One line per case in the results file `eval:tool-use` prints at the end. */
function record(entry: Record<string, unknown>) {
  const file = process.env.CATKIT_TOOL_USE_RESULTS;
  if (file) fs.appendFileSync(file, `${JSON.stringify(entry)}\n`);
}

export function toolUseEval(spec: ToolUseCase) {
  return defineEval({
    description: `[${spec.kind}] ${spec.description}`,
    tags: ["tool-use", spec.kind, "stubbed"],
    timeoutMs: spec.timeoutMs ?? 420_000,
    async test(t) {
      // The runner always points CATKIT_DATA_DIR at a scratch folder; never touch real packs.
      if (!process.env.CATKIT_DATA_DIR || process.env.CATKIT_EVAL_TOOL_STUBS !== "1")
        throw new Error("Run this eval with `pnpm eval:tool-use`.");
      const model = conductorModelId(process.env.CATKIT_EVAL_MODEL ?? "gpt-6-luna");
      const { id: packId, name } = createPack(spec.pack);
      for (const note of spec.notes ?? []) savePackNote(packId, note);
      const headers = { [packHeader]: packId };
      const context = {
        catkitPackId: packId,
        catkitThreadId: packId,
        threadTitle: "New chat",
        threadScope: spec.scope ? { kind: "model", itemId: spec.scope.itemId } : { kind: "pack" },
        scopeName: spec.scope?.name ?? name,
        packName: name,
        styleNotes: "",
        modelCount: 0,
        sceneCount: 1,
        palettes: [],
        tagged: [],
      };
      const stubs = [...spec.stubs(packId), ...unavailable(spec.stubs(packId))];

      const outcomes = await Promise.all(
        Array.from({ length: samples }, async (): Promise<Outcome> => {
          try {
            const session = await t.session({ stubs, headers });
            const turn = await session.send(
              eveMessageBody(model, spec.prompt, [], {
                ...context,
                catkitMessageId: crypto.randomUUID(),
              }).message,
              { headers },
            );
            const uses = toolUses(turn.events);
            const skills = skillLoads(turn.events);
            if (turn.status === "failed")
              return { problems: [], calls: trace(uses), error: "the turn failed" };
            return {
              problems: spec.grade({ uses, message: turn.reply ?? "", skills }),
              calls: `${skills.length ? `skills: ${skills.join(", ")}; ` : ""}${trace(uses)}`,
            };
          } catch (cause) {
            return {
              problems: [],
              calls: "",
              error: cause instanceof Error ? cause.message : String(cause),
            };
          }
        }),
      );

      const ran = outcomes.filter((outcome) => !outcome.error);
      const failed = ran.filter((outcome) => outcome.problems.length);
      outcomes.forEach((outcome, index) =>
        t.log(
          `sample ${index + 1}: ${
            outcome.error
              ? `ERROR ${outcome.error}`
              : outcome.problems.length
                ? `FAIL ${outcome.problems.join("; ")}`
                : "pass"
          }\n  ${outcome.calls}`,
        ),
      );
      record({
        id: spec.id,
        kind: spec.kind,
        model,
        ran: ran.length,
        failed: failed.length,
        outcomes,
      });
      t.check(
        failed.length,
        satisfies(
          (count) => casePasses(ran.length, Number(count)),
          `fewer than half of ${ran.length} samples failed (${model}, ${outcomes.length - ran.length} errored)`,
        ),
      );
    },
  });
}

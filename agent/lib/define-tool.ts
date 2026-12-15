import {
  defineTool as eveDefineTool,
  toolOutput,
  type ToolContext,
  type ToolModelOutput,
} from "eve/tools";
import { runInEngine } from "./engine-call.ts";

/**
 * The most text one tool result may put in the agent's context: about 25K tokens.
 * Tools keep their results far smaller by summarising past a size and letting the
 * agent filter or page (AGENTS.md, "Design for big packs"); this cap catches the one
 * that doesn't. Uncapped, a single pack read sent 420K characters and the turn reached
 * 365K input tokens, costing dollars and compacting the conversation over and over.
 */
export const maxToolResultChars = 100_000;

/** The text a model output carries; images and files are sized by their pixels, not here. */
export function modelOutputChars(output: ToolModelOutput): number {
  if (output.type === "text" || output.type === "error-text") return output.value.length;
  if (output.type === "json") return JSON.stringify(output.value)?.length ?? 0;
  return output.value.reduce((sum, part) => sum + (part.type === "text" ? part.text.length : 0), 0);
}

export function oversizedResultMessage(chars: number): string {
  return `CatKit withheld this result: it was ${chars.toLocaleString("en")} characters, over the ${maxToolResultChars.toLocaleString("en")} a tool result may put in your context. The call itself ran; only its result is withheld. Ask for less: pass a filter, a query, a page or specific IDs, or read one item at a time. A result this large is a CatKit bug; mention it in your reply.`;
}

const withheldIfOversized = (shown: ToolModelOutput): ToolModelOutput => {
  const chars = modelOutputChars(shown);
  return chars > maxToolResultChars ? toolOutput.text(oversizedResultMessage(chars)) : shown;
};

const isAsyncIterable = (value: unknown): value is AsyncIterable<unknown> =>
  typeof value === "object" && value !== null && Symbol.asyncIterator in value;

type Definition = Parameters<typeof eveDefineTool>[0];

/**
 * A tool about the conversation itself, such as its plan or its memory, which runs in Eve.
 * Every result is held under maxToolResultChars. A tool with
 * toModelOutput is measured on what it sends the model (its images aside), and an
 * oversized one sends the withheld message instead; any other tool's execute fails
 * with that message, which Eve shows the agent as the tool's error.
 */
export const defineChatTool = ((definition: Definition) => {
  const { execute, toModelOutput } = definition as {
    execute?: (...args: unknown[]) => unknown;
    toModelOutput?: (output: unknown) => ToolModelOutput | Promise<ToolModelOutput>;
  };
  if (toModelOutput)
    return eveDefineTool({
      ...definition,
      toModelOutput: (output: unknown) => {
        const shown = toModelOutput(output);
        return shown instanceof Promise
          ? shown.then(withheldIfOversized)
          : withheldIfOversized(shown);
      },
    } as Definition);
  if (!execute) return eveDefineTool(definition);
  const checked = (result: unknown) => {
    if (isAsyncIterable(result)) return result;
    const chars = JSON.stringify(result)?.length ?? 0;
    if (chars > maxToolResultChars) throw new Error(oversizedResultMessage(chars));
    return result;
  };
  return eveDefineTool({
    ...definition,
    // A synchronous tool stays synchronous, so its errors throw where they did.
    execute: (...args: unknown[]) => {
      const result = execute(...args);
      return result instanceof Promise ? result.then(checked) : checked(result);
    },
  } as Definition);
}) as typeof eveDefineTool;

/**
 * A tool that works on packs. Eve declares it and shows its result to the model, and the
 * engine runs its `execute`, with every other agent's work. Only Eve names the tool in
 * the call's context, so a call without a name is the engine's own.
 */
export const defineTool = ((definition: Definition) => {
  const { execute } = definition as { execute(input: unknown, ctx: ToolContext): unknown };
  return defineChatTool({
    ...definition,
    execute: (input: unknown, ctx: ToolContext) =>
      ctx?.toolName ? runInEngine(ctx.toolName, input, ctx) : execute(input, ctx),
  } as Definition);
}) as typeof eveDefineTool;

import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  createIdGenerator,
  wrapLanguageModel,
  type LanguageModel,
  type LanguageModelMiddleware,
} from "ai";
import { askEndpoint, savedEndpoint } from "./endpoint.ts";
import { chatCompletions } from "./opencode-go.ts";

/** Letters and digits, nine of them: what the strictest servers accept back. */
const callId = createIdGenerator({ size: 9 });

/**
 * Gives every tool call an ID of its own. Some servers count from zero in each answer, and
 * CatKit takes a call with an ID it has seen for the same call again.
 */
export const ownCallIds: LanguageModelMiddleware = {
  wrapGenerate: async ({ doGenerate }) => {
    const result = await doGenerate();
    return {
      ...result,
      content: result.content.map((part) =>
        part.type === "tool-call" ? { ...part, toolCallId: callId() } : part,
      ),
    };
  },
  wrapStream: async ({ doStream }) => {
    const result = await doStream();
    const given = new Map<string, string>();
    const own = (id: string) => {
      if (!given.has(id)) given.set(id, callId());
      return given.get(id)!;
    };
    return {
      ...result,
      stream: result.stream.pipeThrough(
        new TransformStream({
          transform(part, controller) {
            if (part.type === "tool-call")
              controller.enqueue({ ...part, toolCallId: own(part.toolCallId) });
            else if (
              part.type === "tool-input-start" ||
              part.type === "tool-input-delta" ||
              part.type === "tool-input-end"
            )
              controller.enqueue({ ...part, id: own(part.id) });
            else controller.enqueue(part);
          },
        }),
      ),
    };
  },
};

/** A model on one of the person's own endpoints, from an ID such as `ollama/qwen3-vl:8b`. */
export function endpointModel(id: string): LanguageModel {
  const slash = id.indexOf("/");
  const name = id.slice(0, slash);
  const endpoint = savedEndpoint(name);
  const provider = createOpenAICompatible({
    name,
    baseURL: endpoint.baseUrl,
    ...(endpoint.key && { apiKey: endpoint.key }),
    headers: { "User-Agent": "CatKit" },
    includeUsage: true,
    fetch: (input, init) => askEndpoint(name, endpoint, input, init),
  });
  return wrapLanguageModel({
    model: provider.chatModel(id.slice(slash + 1)),
    middleware: [...chatCompletions, ownCallIds],
  });
}

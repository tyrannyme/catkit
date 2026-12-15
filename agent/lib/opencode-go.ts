import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware } from "ai";
import { savedProviderSettings } from "./provider-settings.ts";
import { portableToolSchemas } from "./tool-schema.ts";

type Prompt = Parameters<
  NonNullable<LanguageModelMiddleware["transformParams"]>
>[0]["params"]["prompt"];
type ToolOutputPart = Extract<
  Extract<Prompt[number], { role: "tool" }>["content"][number],
  { type: "tool-result" }
>["output"] & { type: "content" };
type ImagePart = Extract<ToolOutputPart["value"][number], { type: "file" }>;

const isImage = (part: ToolOutputPart["value"][number]): part is ImagePart =>
  part.type === "file" && part.mediaType.startsWith("image");

export function openCodeGoKey(): string {
  const key = savedProviderSettings().opencodeGoKey;
  if (key) return key;
  throw new Error("Connect OpenCode Go in CatKit’s settings under Connections to use this model.");
}

/**
 * Chat Completions tool messages are text-only, and the provider would serialize
 * tool-returned images as base64 text. Leave a placeholder in each tool result and
 * show the images in a user message after the tool messages.
 */
export function moveToolImagesToUserMessages(prompt: Prompt): Prompt {
  const result: Prompt = [];
  let pending: Array<{ type: "text"; text: string } | ImagePart> = [];
  const flush = () => {
    if (pending.length) result.push({ role: "user", content: pending });
    pending = [];
  };
  for (const message of prompt) {
    if (message.role !== "tool") {
      flush();
      result.push(message);
      continue;
    }
    const content = message.content.map((part) => {
      if (part.type !== "tool-result" || part.output.type !== "content") return part;
      const images = part.output.value.filter(isImage);
      if (!images.length) return part;
      pending.push({
        type: "text",
        text: `Images returned by ${part.toolName} (${part.toolCallId}):`,
      });
      pending.push(...images);
      const value = part.output.value
        .map((item) => {
          if (item.type === "text") return item.text;
          if (isImage(item)) return "[image shown in the next user message]";
          return JSON.stringify(item);
        })
        .join("\n");
      return { ...part, output: { type: "text" as const, value } };
    });
    result.push({ ...message, content });
  }
  flush();
  return result;
}

/** What every Chat Completions server needs of a prompt with CatKit's tools and pictures. */
export const chatCompletions: LanguageModelMiddleware[] = [
  portableToolSchemas,
  {
    transformParams: async ({ params }) => ({
      ...params,
      prompt: moveToolImagesToUserMessages(params.prompt),
    }),
  },
];

export function openCodeGo(model: string, sessionId: string): LanguageModel {
  const provider = createOpenAICompatible({
    name: "opencode-go",
    baseURL: "https://opencode.ai/zen/go/v1",
    apiKey: openCodeGoKey(),
    // OpenCode asks third-party clients to identify themselves and send a stable
    // conversation ID for routing and prompt caching.
    headers: { "User-Agent": "CatKit", "x-opencode-session": sessionId },
    includeUsage: true,
    fetch: async (input, init) => {
      const response = await fetch(input, init);
      if (response.status === 401)
        throw new Error(
          "OpenCode Go rejected the saved API key. Update it in CatKit’s settings under Connections.",
        );
      return response;
    },
  });
  return wrapLanguageModel({
    model: provider.chatModel(model),
    middleware: chatCompletions,
  });
}

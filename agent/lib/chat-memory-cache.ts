import { wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware } from "ai";

const cache = { anthropic: { cacheControl: { type: "ephemeral" as const } } };

/** Four-line blocks retain Anthropic's prefix cache as the view appends. */
export function memoryCacheBlocks(text: string) {
  const start = text.indexOf("<chat>\n");
  const end = text.lastIndexOf("</chat>");
  if (start < 0 || end < start) return [{ type: "text" as const, text }];
  const prefix = text.slice(0, start + 7);
  const lines = text.slice(start + 7, end).split("\n");
  if (lines.at(-1) === "") lines.pop();
  const parts: { type: "text"; text: string; providerOptions?: typeof cache }[] = [
    { type: "text", text: prefix },
  ];
  const whole = Math.floor(lines.length / 4) * 4;
  for (let index = 0; index < lines.length; index += 4) {
    const stop = Math.min(index + 4, lines.length);
    parts.push({
      type: "text",
      text: `${lines.slice(index, stop).join("\n")}\n`,
      ...(stop === whole && { providerOptions: cache }),
    });
  }
  parts.push({ type: "text", text: text.slice(end) });
  return parts;
}

export const chatMemoryCache: LanguageModelMiddleware = {
  transformParams: async ({ params }) => ({
    ...params,
    prompt: params.prompt.map((message) =>
      message.role !== "user"
        ? message
        : {
            ...message,
            content: message.content.flatMap((part) =>
              part.type === "text" && part.text.includes("Your chat memory is a binary tree")
                ? memoryCacheBlocks(part.text)
                : [part],
            ),
          },
    ),
  }),
};

export const withChatMemoryCache = (model: Exclude<LanguageModel, string>) =>
  wrapLanguageModel({ model, middleware: chatMemoryCache });

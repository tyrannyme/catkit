import { messageForModel, type ConductorModelId } from "./models.ts";

export type EveAttachment = { type: "file"; data: string; mediaType: string; filename: string };

/** Keep context in durable message content, so compaction cannot split a tool call/result pair. */
export function eveMessageBody(
  model: ConductorModelId,
  text: string,
  attachments: EveAttachment[],
  context: Record<string, unknown>,
) {
  const serialized = JSON.stringify({
    ...context,
    catkitMessageId: crypto.randomUUID(),
  }).replaceAll("<", "\\u003c");
  return {
    message: [
      {
        type: "text" as const,
        text: messageForModel(model, `<catkit-context>\n${serialized}\n</catkit-context>\n${text}`),
      },
      ...attachments,
    ],
  };
}

/** The context object a CatKit client sent with a message, if it has a readable one. */
export function messageContext(message: string): Record<string, unknown> | undefined {
  const line = message.match(
    /^(?:<catkit-model>[^\n]*<\/catkit-model>\n)?<catkit-context>\n([^\n]*)\n<\/catkit-context>\n/,
  )?.[1];
  if (!line) return undefined;
  try {
    const context: unknown = JSON.parse(line);
    return context && typeof context === "object" && !Array.isArray(context)
      ? (context as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function visibleChatText(value: string): string {
  const text = value.replace(/^<catkit-model>[^\n]*?<\/catkit-model>\n?/, "");
  return (
    text
      .replace(/^<catkit-context>\n[^\n]*\n<\/catkit-context>\n/, "")
      // Eve echoes attachments as trailing `[file: name (type)]` lines; the chat shows them itself.
      .replace(/(?:\n\[file: [^\]\n]+ \([^)\n]+\)\])+$/, "")
  );
}

/** Another pack a message mentions: the agent may read it and copy from it, never change it. */
export type MentionedPack = { packId: string; name: string };

/** The tag the composer adds for another pack, e.g. `@{pack: Chess Set}`. */
export const packTag = (name: string) => `@{pack: ${name}}`;

const maxMentionedPacks = 8;

/**
 * The other packs a message's `@{pack: Name}` tags name, in order, matched by
 * name without case. The thread's own pack and unknown names are left out.
 */
export function mentionedPacks(
  text: string,
  packs: ReadonlyArray<{ id: string; name: string }>,
  ownPackId: string,
): MentionedPack[] {
  const found = new Map<string, MentionedPack>();
  for (const [, name] of text.matchAll(/@\{pack:\s*([^}\n]{1,200})\}/gi)) {
    const key = name!.trim().toLowerCase();
    const pack = packs.find(
      (item) => item.id !== ownPackId && item.name.trim().toLowerCase() === key,
    );
    if (pack && !found.has(pack.id)) found.set(pack.id, { packId: pack.id, name: pack.name });
  }
  return [...found.values()].slice(0, maxMentionedPacks);
}

/** The mentioned packs a message context carries; anything malformed is dropped. */
export function contextPacks(context: Record<string, unknown> | undefined): MentionedPack[] {
  const value = context?.mentionedPacks;
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((entry): MentionedPack[] => {
      const { packId, name } = (entry ?? {}) as Record<string, unknown>;
      return typeof packId === "string" &&
        /^[a-f0-9-]{36}$/.test(packId) &&
        typeof name === "string"
        ? [{ packId, name: name.slice(0, 120) }]
        : [];
    })
    .slice(0, maxMentionedPacks);
}

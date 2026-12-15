import { isAutomaticMessage } from "./chat-continuation.ts";
import { visibleChatText } from "./chat-message.ts";

/** One turn of the conversation, as the prediction model reads it. */
export type PredictionTurn = { role: "user" | "assistant"; text: string };

type TranscriptPart =
  | { type: "text"; text: string }
  | { type: "tool"; name: string; subject?: string }
  | { type: string };

const maxTurns = 16;
const maxTurnChars = 2000;

/** The latest turns of a chat, as plain text: the user's own words and what the agent said and did. */
export function predictionTranscript(
  messages: readonly { role: "user" | "assistant"; parts: readonly TranscriptPart[] }[],
): PredictionTurn[] {
  const turns = messages.flatMap((message): PredictionTurn[] => {
    const lines = message.parts.flatMap((part) => {
      if (part.type === "text" && "text" in part)
        return [message.role === "user" ? visibleChatText(part.text) : part.text];
      if (part.type === "tool" && "name" in part)
        return [`[${part.name}${part.subject ? `: ${part.subject}` : ""}]`];
      return [];
    });
    const text = lines.join("\n").trim();
    // CatKit's own follow-ups don't show how the user talks.
    if (!text || isAutomaticMessage(text)) return [];
    // The end of a long reply is what the next message answers.
    const clipped = text.length > maxTurnChars ? `…${text.slice(-maxTurnChars)}` : text;
    return [{ role: message.role, text: clipped }];
  });
  return turns.slice(-maxTurns);
}

export const predictionInstructions = `You predict the next message the user will send to CatKit, an AI agent that builds 3D game assets in Blender with them.

Read the conversation and write the one message the user is most likely to send next, in their voice: their length, tone, capitalisation and habits. Usually it is short: approving and moving on, asking for a specific fix, or the obvious next step. Be concrete about what the agent just did; never generic.

Reply with only the message text, on one line, without quotes. If the user's next move is not predictable, reply with nothing.`;

/** The prompt for one prediction. */
export function predictionPrompt(turns: readonly PredictionTurn[]): string {
  return turns
    .map(({ role, text }) => `<${role}>\n${text.replaceAll("<", "‹")}\n</${role}>`)
    .join("\n\n");
}

/** A model's reply as a composer suggestion: one line, unquoted, or null. */
export function predictionText(reply: string): string | null {
  const line = reply.trim().split("\n")[0]?.trim() ?? "";
  const text = line.replace(/^["“'](.*)["”']$/, "$1").trim();
  return text && text.length <= 400 ? text : null;
}

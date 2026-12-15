import type { PackModel } from "@shared/pack.ts";
import type { ConversationStatus } from "./conversation-registry.ts";

export type CommandGroup = "Actions" | "Conversations" | "Models" | "Scenes" | "Packs" | "Settings";

export type Command = {
  id: string;
  group: CommandGroup;
  label: string;
  /** Shown faintly after the label, such as what the command acts on. */
  detail?: string;
  shortcut?: string;
  /** Words that find the command without being in its label. */
  keywords?: string[];
  /** A conversation's state, shown as the picker shows it. */
  status?: ConversationStatus;
  /** A conversation listed before anything is typed; the rest are found by searching. */
  recent?: boolean;
  /** A model, shown by its thumbnail before the name. */
  thumbnail?: { packId: string; model: PackModel };
  run(): void;
};

const groupOrder: CommandGroup[] = [
  "Actions",
  "Conversations",
  "Models",
  "Scenes",
  "Packs",
  "Settings",
];

/**
 * How well `query` matches: 3 when the label starts with it, 2 when a word in the label
 * does, 1 when it appears anywhere in the label, detail or keywords, 0 otherwise. Every
 * word of a multi-word query must match.
 */
export function commandScore(command: Command, query: string): number {
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return 1;
  const label = command.label.toLocaleLowerCase();
  const rest = [command.detail ?? "", ...(command.keywords ?? [])].join(" ").toLocaleLowerCase();
  let score = 3;
  for (const word of words) {
    const wordScore = label.startsWith(word)
      ? 3
      : label.split(/[\s—–·/-]+/).some((part) => part.startsWith(word))
        ? 2
        : label.includes(word) || rest.includes(word)
          ? 1
          : 0;
    if (!wordScore) return 0;
    score = Math.min(score, wordScore);
  }
  return score;
}

/**
 * Ctrl K's results: matching commands grouped as Actions, Conversations, Models, Scenes,
 * Packs and Settings, best matches first within a group, at most `perGroup` each unless
 * the group is in `expanded`. `more` counts the matches a group leaves out. With
 * nothing typed, Conversations lists only the recent ones.
 */
export function searchCommands(
  commands: readonly Command[],
  query: string,
  perGroup = 6,
  expanded: ReadonlySet<CommandGroup> = new Set(),
): Array<{ group: CommandGroup; commands: Command[]; more: number }> {
  const typing = query.trim() !== "";
  const scored = commands
    .filter((command) => typing || command.group !== "Conversations" || command.recent)
    .map((command, index) => ({ command, index, score: commandScore(command, query) }))
    .filter((item) => item.score > 0);
  return groupOrder.flatMap((group) => {
    const matches = scored
      .filter((item) => item.command.group === group)
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .map((item) => item.command);
    const shown = expanded.has(group) ? matches : matches.slice(0, perGroup);
    return matches.length ? [{ group, commands: shown, more: matches.length - shown.length }] : [];
  });
}

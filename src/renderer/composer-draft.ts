import { readCitations, type Citation } from "./citations.ts";

/** What was being typed in a conversation: the text and the citations beside it. */
export type ComposerDraft = { input: string; citations: Citation[] };

export const emptyDraft: ComposerDraft = { input: "", citations: [] };

/** How long typing pauses before the draft is written. */
export const draftSaveDelayMs = 300;

export function draftStorageKey(packId: string, threadId: string): string {
  return `catkit.draft.${packId}.${threadId}`;
}

export function loadDraft(storage: Pick<Storage, "getItem">, key: string): ComposerDraft {
  try {
    const raw = storage.getItem(key);
    if (!raw) return emptyDraft;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      input: typeof parsed.input === "string" ? parsed.input : "",
      citations: readCitations(parsed.citations),
    };
  } catch {
    return emptyDraft;
  }
}

/** Writes the draft, or forgets it once nothing is left in it. */
export function saveDraft(
  storage: Pick<Storage, "setItem" | "removeItem">,
  key: string,
  draft: ComposerDraft,
): void {
  try {
    if (!draft.input && !draft.citations.length) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(draft));
  } catch {
    // A full or unavailable storage keeps the draft for this session only.
  }
}

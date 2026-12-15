import { defineMemoryProvider, type MemoryScope, type MemoryScopeContext } from "eve/memory";
import { getPack } from "../../src/main/store.ts";
import { formatPackNotes } from "../../src/shared/pack-notes.ts";
import { currentPackId } from "./pack-access.ts";

/** The pack named by CatKit's authenticated request, never by the model. */
export function packScope(context: Pick<MemoryScopeContext, "session">): string | null {
  const packId = context.session.auth.current?.attributes.packId;
  return typeof packId === "string" && /^[a-f0-9-]{36}$/.test(packId) ? packId : null;
}

/** The request's pack for a notes tool, or an error the agent can report. */
export function requestPack(context: Pick<MemoryScopeContext, "session">): string {
  const packId = currentPackId() ?? (context.session ? packScope(context) : null);
  if (!packId) throw new Error("Pack notes need a chat request from an open CatKit pack.");
  return packId;
}

const scopedPack = (scope: MemoryScope) => scope.value as string;

const recall = ({ memory }: { memory: { scope: MemoryScope } }) => ({
  // One stable ID, so each turn's copy replaces the last instead of accumulating.
  messages: [
    { id: "pack-notes", content: formatPackNotes(getPack(scopedPack(memory.scope)).notes ?? []) },
  ],
});

/**
 * Notes are stored in the pack itself, so backups and every thread share them.
 * Saving and removing are the static save_pack_note and remove_pack_note tools.
 * A memory provider's tools would be resolved per turn, and Eve checkpoints that
 * resolver's whole call context, every message and image included, at every
 * step, until a long session's replay exceeds JavaScript's string limit.
 */
export const packNotes = defineMemoryProvider({
  recall: { "turn.started": recall },
});

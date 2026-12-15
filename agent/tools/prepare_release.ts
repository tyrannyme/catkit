import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { getPack, releaseCheck, releaseSummary } from "../../src/main/store.ts";
import { writablePack } from "../lib/pack-access.ts";

const pieceLimit = 12;

export default defineTool({
  // Rarely used (at most 0.2% of calls in the build of a 362-model pack), so it stays out of
  // every call's tool list; the agent finds it with eve__search. See AGENTS.md.
  deferred: true,
  description:
    "Check whether the pack is ready to release, without building anything. A release is the store ZIP the user uploads: every deliverable model, each marked Ready with a Blend file, as GLB, FBX and Blend with previews, the palette atlases, the showcase scene with its picture, the license in full and a README. Returns what the license, the notes, the showcase scene and each model's collision will be, the suggested version, the pieces (counted by status and change when there are many), the blocking problems and the warnings (pack rules, the Godot check), each problem once with the pieces it applies to, and the releases built so far. Fix what you can; the user builds the ZIP from Releases in the app.",
  inputSchema: z.object({ packId: z.string().uuid() }),
  async execute({ packId }) {
    writablePack(packId);
    const check = releaseCheck(packId);
    // A big pack shares most problems, such as 300 planned models "Not marked Ready":
    // each problem is listed once with the pieces it applies to, the first few named.
    const list = (warning: boolean) => {
      const groups = new Map<string, Array<{ modelId: string; name: string }>>();
      const pack: string[] = [];
      for (const issue of check.issues.filter((item) => !!item.warning === warning)) {
        const piece = issue.modelId && check.pieces.find((item) => item.modelId === issue.modelId);
        if (!piece) {
          pack.push(issue.message);
          continue;
        }
        const key = issue.group ?? issue.text;
        groups.set(key, [...(groups.get(key) ?? []), { modelId: piece.modelId, name: piece.name }]);
      }
      return [
        ...pack.map((problem) => ({ problem })),
        ...[...groups].map(([problem, pieces]) => ({
          problem,
          pieces: pieces.slice(0, pieceLimit),
          ...(pieces.length > pieceLimit && { morePieces: pieces.length - pieceLimit }),
        })),
      ];
    };
    const blockers = list(false);
    const count = (values: Array<string | undefined>) => {
      const counts: Record<string, number> = {};
      for (const value of values) if (value) counts[value] = (counts[value] ?? 0) + 1;
      return counts;
    };
    const changes = count(check.pieces.map((piece) => piece.change));
    return {
      ready: blockers.length === 0,
      version: check.version,
      pieces:
        check.pieces.length <= pieceLimit
          ? check.pieces.map(({ modelId, name: pieceName, status, change }) => ({
              modelId,
              name: pieceName,
              status,
              ...(change ? { change } : {}),
            }))
          : {
              total: check.pieces.length,
              byStatus: count(check.pieces.map((piece) => piece.status)),
              ...(Object.keys(changes).length && { byChange: changes }),
            },
      blockers,
      warnings: list(true),
      ...(await releaseSummary(packId)),
      godotCheck: check.godot && {
        checkedAt: check.godot.checkedAt,
        failing: check.godot.failing.slice(0, pieceLimit),
        ...(check.godot.failing.length > pieceLimit && {
          moreFailing: check.godot.failing.length - pieceLimit,
        }),
        changed: check.godot.changed.slice(0, pieceLimit),
        ...(check.godot.changed.length > pieceLimit && {
          moreChanged: check.godot.changed.length - pieceLimit,
        }),
      },
      history: (getPack(packId).releaseHistory ?? []).map((release) => ({
        version: release.version,
        createdAt: release.createdAt,
        pieces: release.pieces.length,
      })),
      next: blockers.length
        ? "Resolve the blockers, or tell the user which ones need their decision."
        : "Tell the user the pack is ready to build from Releases.",
    };
  },
});

import path from "node:path";
import { defineEval } from "eve/evals";
import { satisfies } from "eve/evals/expect";
import { eveMessageBody } from "../src/shared/chat-message.ts";
import { packHeader } from "../src/shared/pack-notes.ts";
import { createPack, getPack } from "../src/main/store.ts";

export default defineEval({
  description:
    "Research a real-world reference on the web, keep it as a pack note, and use the note from a fresh thread without searching again.",
  tags: ["live-app", "web", "mutating"],
  timeoutMs: 300_000,
  async test(t) {
    const root = process.env.CATKIT_APP_ROOT ?? process.cwd();
    process.env.CATKIT_DATA_DIR ??= path.join(root, ".catkit-data", "packs-data");
    const { id: packId } = createPack("Research notes evaluation");
    const headers = { [packHeader]: packId };
    const message = (text: string) =>
      eveMessageBody("gpt-6.1-sol", text, [], {
        catkitPackId: packId,
        threadScope: { kind: "pack", itemId: packId },
        scopeName: "Research notes evaluation",
      }).message;

    const research = await t.send(
      message(
        "We'll model a EUR-pallet (EPAL 1) later. Look up its exact outer dimensions and how many deck boards and blocks it has, and keep that as a note for the pack. Don't build anything yet.",
      ),
      { headers },
    );
    research.succeeded();
    research.calledTool("web_search");
    research.calledTool("save_pack_note");
    const notes = getPack(packId).notes ?? [];
    t.check(
      notes.map((note) => note.text).join("\n"),
      satisfies(
        (text) =>
          typeof text === "string" &&
          /1[ ,.]?200/.test(text) &&
          /800/.test(text) &&
          /https?:\/\//.test(text),
        "note keeps the dimensions with a source URL",
      ),
    );

    const recall = await t.send(
      message(
        "What footprint and height should our pallet model have? Answer from what this pack already knows. Don't build anything.",
      ),
      { headers },
    );
    recall.succeeded();
    recall.notCalledTool("web_search");
    t.check(
      recall.reply,
      satisfies(
        (text) => typeof text === "string" && /1[ ,.]?200/.test(text) && /800/.test(text),
        "fresh thread answers from the recalled note",
      ),
    );
    t.noFailedCalls();
    t.log(`Pack: ${packId}; notes: ${JSON.stringify(notes)}`);
    t.log(recall.reply ?? "No message returned");
  },
});

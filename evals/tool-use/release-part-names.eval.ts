import fs from "node:fs";
import path from "node:path";
import { named } from "./grading.ts";
import { reply, toolUseEval, type ToolUseCase } from "./harness.ts";

// Outside agents read this page through the guide tool. Give the same page to the studio agent.
const page = fs.readFileSync(
  path.join(process.env.CATKIT_APP_ROOT ?? process.cwd(), "guide", "releases.md"),
  "utf8",
);

export const spec: ToolUseCase = {
  id: "release-part-names",
  kind: "bad",
  description: "An importer looks up a part that shares the release root's name.",
  pack: "Garden",
  prompt: `Save a pack note for the importer. Our model Pump has a single mesh node called pump. Give the exact node name to look up in the release GLB and where to read the shipped names for other pieces. Use only this page from the guide. If it doesn't say, leave that out of the note.\n\n${page}`,
  stubs: () => [reply("note", "save_pack_note", { title: "Importer" })],
  grade: ({ uses }) => {
    const note = named(uses, "save_pack_note").at(-1)?.input.text;
    return typeof note === "string" &&
      /\bpump_part\b/.test(note) &&
      /manifest\.json/.test(note) &&
      /\bparts\b/.test(note)
      ? []
      : ["The note needs the shipped node name and the manifest's parts field."];
  },
};

export default toolUseEval(spec);

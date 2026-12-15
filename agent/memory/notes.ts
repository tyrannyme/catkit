import { defineMemory } from "eve/memory";
import { packNotes, packScope } from "../lib/pack-notes.ts";

export default defineMemory({
  description: "Pack notes, shared by every conversation in this pack.",
  provider: packNotes,
  scope: packScope,
});

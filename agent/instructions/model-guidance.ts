import { defineDynamic, defineInstructions } from "eve/instructions";
import { guidanceForModel } from "../lib/instruction-guidance.ts";
import { selectedConductorModel } from "../lib/model-selection.ts";
import { selectedSkipReview } from "../lib/agent-roles.ts";

const skipReview = `The user skipped the independent reviewer in the agent setup to move fast. Don't request blockout reviews. Setting ready runs only CatKit's automatic checks, so check each returned preview against the brief yourself before setting it.`;

// Eve evaluates this before every model call and adds the text again only when it changes.
export default defineDynamic(() =>
  defineInstructions({
    content: [guidanceForModel(selectedConductorModel()), selectedSkipReview() && skipReview]
      .filter(Boolean)
      .join("\n\n"),
  }),
);

import { defineHook } from "eve/hooks";
import { rememberAgentRoles } from "../lib/agent-roles.ts";
import { deliveredText } from "../lib/delivered-text.ts";
import { rememberIncomingModel } from "../lib/model-selection.ts";
import { rememberReasoning } from "../lib/reasoning.ts";

export default defineHook({
  events: {
    "delivery.consumed": (event) => {
      const message = deliveredText(event);
      rememberIncomingModel(message);
      rememberReasoning(message);
      rememberAgentRoles(message);
    },
  },
});

import { defineHook } from "eve/hooks";
import { deliveredText } from "../lib/delivered-text.ts";
import { endAgentTurn, rememberPackAccess, startAgentTurn } from "../lib/pack-access.ts";

export default defineHook({
  events: {
    // Eve starts a turn before the message that started it is received.
    "turn.started": () => startAgentTurn(),
    "delivery.consumed": (event) => rememberPackAccess(deliveredText(event)),
    "turn.settled": (event) => endAgentTurn(event.data.outcome),
    // A failed session can end without settling its turn.
    "session.ended": (event) => {
      if (event.data.outcome === "failed") endAgentTurn("failed");
    },
  },
});

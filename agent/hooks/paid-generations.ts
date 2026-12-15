import { defineHook } from "eve/hooks";
import { deliveredText } from "../lib/delivered-text.ts";
import { rememberPaidGenerations } from "../lib/paid-generations.ts";

export default defineHook({
  events: {
    "delivery.consumed": (event) => rememberPaidGenerations(deliveredText(event)),
  },
});

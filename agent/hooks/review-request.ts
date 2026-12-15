import { defineHook } from "eve/hooks";
import { deliveredText } from "../lib/delivered-text.ts";
import { rememberReviewRequest } from "../lib/review-request.ts";

export default defineHook({
  events: {
    "delivery.consumed": (event) => rememberReviewRequest(deliveredText(event)),
  },
});

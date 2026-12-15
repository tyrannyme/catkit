import { defineEvalConfig } from "eve/evals";
import { efficiencyReporter } from "./efficiency.ts";

// The live app and Blender are shared resources; never run scene evals concurrently.
// Every eval also records its wall time, steps, tokens and cost.
export default defineEvalConfig({
  maxConcurrency: 1,
  timeoutMs: 180_000,
  reporters: [efficiencyReporter()],
});

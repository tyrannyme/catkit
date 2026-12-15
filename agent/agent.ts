import { wrapLanguageModel, type LanguageModel } from "ai";
import { defineAgent, defineDynamic } from "eve";
import { eveCompactionShare, eveWindowTokens } from "../src/shared/chat-threads.ts";
import {
  conductorProvider,
  isCurrentClaude,
  providerModelName,
  type ConductorModelId,
} from "../src/shared/models.ts";
import { recommendedReasoning } from "../src/shared/reasoning.ts";
import { claude, claudeAgentOptions } from "./lib/anthropic.ts";
import { codex } from "./lib/codex.ts";
import { compactionGuard } from "./lib/compaction-guard.ts";
import { withConnectionRetry } from "./lib/connection-retry.ts";
import { endpointModel } from "./lib/endpoint-model.ts";
import { selectedConductorModel } from "./lib/model-selection.ts";
import { openCodeGo } from "./lib/opencode-go.ts";
import { selectedReasoning } from "./lib/reasoning.ts";
import { withChatMemoryCache } from "./lib/chat-memory-cache.ts";
import { withRefusalsExplained } from "./lib/untested-model.ts";

/** The building agent's model: dropped connections retried, chain compaction stopped. */
const agentModel = (id: ConductorModelId, model: LanguageModel, sessionId: string) =>
  withConnectionRetry(
    wrapLanguageModel({
      model: withRefusalsExplained(id, model) as Parameters<typeof wrapLanguageModel>[0]["model"],
      middleware: compactionGuard(sessionId),
    }),
    sessionId,
  );

export default defineAgent({
  // CatKit operates on local pack assets through its own tools. The default
  // sandbox shell/filesystem and root-copy delegation describe a different
  // workspace and let parallel agents contend for the same Blender scene.
  defaultTools: false,
  compaction: { threshold: eveCompactionShare },
  // Eve resolves the model before every model call.
  model: defineDynamic((ctx) => {
    const model = selectedConductorModel();
    const name = providerModelName(model);
    switch (conductorProvider(model)) {
      case "anthropic":
        return {
          model: agentModel(model, withChatMemoryCache(claude(name)), ctx.session.id),
          reasoning: selectedReasoning() ?? recommendedReasoning.anthropic,
          modelContextWindowTokens: eveWindowTokens(model),
          ...(isCurrentClaude(model) && {
            modelOptions: { providerOptions: claudeAgentOptions(name) },
          }),
        };
      case "opencode-go":
        return {
          model: agentModel(model, openCodeGo(name, ctx.session.id), ctx.session.id),
          modelContextWindowTokens: eveWindowTokens(model),
        };
      case "endpoint":
        return {
          model: agentModel(model, endpointModel(model), ctx.session.id),
          modelContextWindowTokens: eveWindowTokens(model),
        };
      case "codex":
        return {
          model: agentModel(model, codex(name), ctx.session.id),
          reasoning: selectedReasoning() ?? recommendedReasoning.codex,
          modelContextWindowTokens: eveWindowTokens(model),
        };
    }
  }),
});

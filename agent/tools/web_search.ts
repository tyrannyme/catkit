import { anthropic } from "@ai-sdk/anthropic";
import { jsonSchema, streamText, type LanguageModel, type Tool } from "ai";
import { chatgpt } from "eve/models/openai";
import { defineChatTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { researchModels, type ResearchProvider } from "../../src/shared/agent-setup.ts";
import { selectedResearch, streamErrors } from "../lib/agent-roles.ts";
import { callUsage } from "../lib/call-usage.ts";
import { claude, claudeProviderOptions } from "../lib/anthropic.ts";
import { withConnectionRetry } from "../lib/connection-retry.ts";

// Eve's built-in web_search picks a search backend from the agent's model. CatKit
// picks the model each step, so Eve would choose AI Gateway search, which neither
// Codex nor OpenCode Go can run. The research provider the user chose answers with
// its own search instead, whichever model is chatting.

const instructions = `You research the web for an agent building 3D game assets in Blender and three.js. Search, open the most useful pages, and answer the request with concrete facts, dimensions, names, API calls or code that the agent can use directly. Prefer primary sources: official documentation, manufacturers, museums and reputable references. Say when sources disagree or when you found nothing reliable. Cite the URL of each source next to what it supports. Be concise.`;

export const webSearchTool: Tool = {
  type: "provider",
  id: "openai.web_search",
  args: {},
  inputSchema: jsonSchema({ type: "object" }),
  isProviderExecuted: true,
};

/** The model and search tool for a research provider. */
export function searcher(provider: ResearchProvider): {
  model: LanguageModel;
  providerOptions?: typeof claudeProviderOptions;
  tools: Record<"web_search", Tool>;
} {
  return provider === "anthropic"
    ? {
        model: withConnectionRetry(claude(researchModels.anthropic)),
        providerOptions: claudeProviderOptions,
        tools: { web_search: anthropic.tools.webSearch_20260209({ maxUses: 5 }) },
      }
    : {
        model: withConnectionRetry(chatgpt(researchModels.codex)),
        tools: { web_search: webSearchTool },
      };
}

/** Replaceable in tests; the default asks the chosen provider's searcher. */
export const webResearcher = {
  async research(request: string, abortSignal?: AbortSignal) {
    // The Codex backend only serves streamed responses.
    const errors = streamErrors();
    const provider = selectedResearch();
    const result = streamText({
      ...searcher(provider),
      reasoning: "high",
      system: instructions,
      prompt: request,
      onError: errors.onError,
      ...(abortSignal ? { abortSignal } : {}),
    });
    const sources = (await errors.read(result.sources)).flatMap((source) =>
      source.sourceType === "url" ? [{ title: source.title, url: source.url }] : [],
    );
    const answer = await errors.read(result.text);
    // Research runs outside Eve's loop; its usage lets the run's cost include it.
    return {
      answer,
      sources,
      usage: callUsage(researchModels[provider], await errors.read(result.usage)),
    };
  },
};

export default defineChatTool({
  // Rarely used (at most 0.2% of calls in the build of a 362-model pack), so it stays out of
  // every call's tool list; the agent finds it with eve__search. See AGENTS.md.
  deferred: true,
  description:
    "Research the web: real-world references for an asset (appearance, proportions, materials, period details), or technical guidance such as Blender Python, glTF or three.js APIs. Ask one specific question with the context needed to answer it. Returns a sourced answer with URLs. Save findings worth keeping as a pack note.",
  inputSchema: z.object({
    request: z.string().trim().min(3).max(1000).describe("What to find out, with what it is for."),
  }),
  execute: ({ request }, { abortSignal }) => webResearcher.research(request, abortSignal),
});

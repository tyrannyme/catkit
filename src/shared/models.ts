/** The models CatKit supports: the releases it is tested with. */
export const conductorModels = [
  { id: "gpt-6-luna", label: "GPT-6 Luna", provider: "codex" },
  { id: "gpt-6.1-terra", label: "GPT-6.1 Terra", provider: "codex" },
  { id: "gpt-6.1-sol", label: "GPT-6.1 Sol", provider: "codex" },
  { id: "gpt-6.3-astra", label: "GPT-6.3 Astra", provider: "codex" },
  { id: "claude-opus-5-5", label: "Claude Opus 5.5", provider: "anthropic" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", provider: "anthropic" },
  { id: "claude-fable-5-1", label: "Claude Fable 5.1", provider: "anthropic" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", provider: "anthropic" },
  // Only vision models with tool calling: CatKit's review loop reads tool-returned images.
  { id: "opencode-go/kimi-k3", label: "Kimi K3", provider: "opencode-go" },
  { id: "opencode-go/qwen3.8-max", label: "Qwen3.8 Max", provider: "opencode-go" },
  { id: "opencode-go/mimo-v2.6-pro", label: "MiMo V2.6 Pro", provider: "opencode-go" },
  { id: "opencode-go/glm-5.3-flash", label: "GLM-5.3 Flash", provider: "opencode-go" },
] as const;

/**
 * A listed model, or any other by name as `provider/name`: `codex/…`, `anthropic/…`,
 * `opencode-go/…`, or the name of an endpoint the person saved, such as `ollama/…`.
 */
export type ConductorModelId = (typeof conductorModels)[number]["id"] | `${string}/${string}`;
/** `endpoint` is every OpenAI-compatible address the person saved. */
export type ConductorProvider = (typeof conductorModels)[number]["provider"] | "endpoint";

export const defaultConductorModel: ConductorModelId = "gpt-6.1-sol";

const modelIds = new Set<string>(conductorModels.map((model) => model.id));

/** True for a model CatKit is tested with. */
export const isTestedModel = (id: string): boolean => modelIds.has(id);

/** Any Sol or Astra release. Saved choices move to the supported one; usage names the one that ran. */
function codexRelease(id: string) {
  const match = /^gpt-(\d+(?:\.\d+)?)-(sol|astra)$/.exec(id);
  if (match) return { version: match[1]!, family: match[2] as "sol" | "astra" };
}

/**
 * Whose model an ID names, and that provider's own name for it. Reads CatKit's IDs and
 * the provider model IDs Eve reports, such as `openai/gpt-6-luna` or `codex:gpt-6.1-sol`.
 */
export function modelParts(id: string): { provider: ConductorProvider; name: string } | undefined {
  const [, known, rest] = /^(codex|openai|anthropic|opencode-go)[:/](.+)$/.exec(id) ?? [];
  if (known && rest)
    return { provider: known === "openai" ? "codex" : (known as ConductorProvider), name: rest };
  if (/^gpt-\d/.test(id)) return { provider: "codex", name: id };
  if (id.startsWith("claude-")) return { provider: "anthropic", name: id };
  const [, endpoint, name] = /^([^/:]+)\/(.+)$/.exec(id) ?? [];
  if (endpoint && name) return { provider: "endpoint", name };
}

/** A Codex release CatKit knows. Includes those whose API rates it doesn't. */
export function isCodexModel(id: string | undefined): boolean {
  const parts = modelParts(id ?? "");
  return parts?.provider === "codex" && (modelIds.has(parts.name) || !!codexRelease(parts.name));
}

/**
 * True for a Claude the current API settings suit: adaptive thinking, compaction on
 * Anthropic's side and a 1M window. Earlier generations have none of them.
 */
export function isCurrentClaude(id: string | undefined): boolean {
  const parts = modelParts(id ?? "");
  if (parts?.provider !== "anthropic") return false;
  return Number(/^claude-(?:[a-z]+-)?(\d+)/.exec(parts.name)?.[1] ?? Infinity) >= 5;
}

export function conductorModelId(value: string): ConductorModelId {
  return knownConductorModel(value) ?? defaultConductorModel;
}

/**
 * The model an ID stands for: a listed one, the successor of a replaced one, or any
 * `provider/name` as it is. Undefined for anything else.
 */
export function knownConductorModel(value: unknown): ConductorModelId | undefined {
  if (typeof value !== "string") return undefined;
  const id = value.trim();
  if (modelIds.has(id)) return id as ConductorModelId;
  const family = codexRelease(id)?.family;
  if (family) return family === "sol" ? "gpt-6.1-sol" : "gpt-6.3-astra";
  // The ID travels in a message's `<catkit-model>` tag.
  if (!/^[a-z0-9][a-z0-9-]*\/[^\s<>]{1,200}$/.test(id)) return undefined;
  const { provider, name } = modelParts(id)!;
  if (provider !== "codex" && provider !== "anthropic") return id as ConductorModelId;
  return modelIds.has(name) ? (name as ConductorModelId) : `${provider}/${name}`;
}

/** The untested models a typed name can mean: one when it starts with a provider, else one for each. */
export function modelsByName(text: string, endpoints: readonly string[] = []): ConductorModelId[] {
  const providers = ["codex", "anthropic", "opencode-go", ...endpoints];
  const slash = text.indexOf("/");
  const prefix = text.slice(0, Math.max(slash, 0)).toLowerCase();
  const ids = providers.includes(prefix)
    ? [`${prefix}${text.slice(slash)}`]
    : providers.map((provider) => `${provider}/${text}`);
  return ids.flatMap((id) => {
    const model = knownConductorModel(id);
    return model && !isTestedModel(model) ? [model] : [];
  });
}

export function conductorProvider(model: ConductorModelId): ConductorProvider {
  return modelParts(model)!.provider;
}

/** The provider as model IDs write it: `codex`, or an endpoint's own name. */
export function providerId(model: ConductorModelId): string {
  const provider = conductorProvider(model);
  return provider === "endpoint" ? model.slice(0, model.indexOf("/")) : provider;
}

/** What the model's own provider calls it. */
export function providerModelName(model: ConductorModelId): string {
  return modelParts(model)!.name;
}

/**
 * The cheap model for CatKit's background calls (memory summaries, titles): Haiku for
 * Claude, Luna for Codex, and the builder itself for anything else.
 */
export function backgroundModel(builder: ConductorModelId): ConductorModelId {
  const provider = conductorProvider(builder);
  return provider === "anthropic"
    ? "claude-haiku-5-5"
    : provider === "codex"
      ? "gpt-6-luna"
      : builder;
}

export function messageForModel(model: ConductorModelId, text: string): string {
  return `<catkit-model>${model}</catkit-model>\n${text}`;
}

export function modelFromMessageText(text: string): ConductorModelId | null {
  const id = /^<catkit-model>([^<\n]+)<\/catkit-model>(?:\n|$)/.exec(text)?.[1];
  return knownConductorModel(id) ?? null;
}

/** A model as the app names it, from CatKit's ID or the provider model ID Eve reports. */
export function reportedConductorModel(
  providerModelId: string,
): { id: string; label: string; provider: ConductorProvider } | undefined {
  const parts = modelParts(providerModelId);
  if (!parts) return undefined;
  const { provider } = parts;
  // Eve writes Claude versions with dots and the API with dashes; a pinned release ends in its date.
  const name =
    provider === "anthropic" ? parts.name.replaceAll(".", "-").replace(/-\d{8}$/, "") : parts.name;
  const listed = conductorModels.find(
    (model) => model.provider === provider && providerModelName(model.id) === name,
  );
  if (listed) return listed;
  const release = provider === "codex" && codexRelease(name);
  if (release) {
    const label = `GPT-${release.version} ${release.family === "sol" ? "Sol" : "Astra"}`;
    return { id: name, label, provider };
  }
  const id = provider === "endpoint" ? providerModelId : `${provider}/${name}`;
  return { id, label: id, provider };
}

/** The picker label for a provider model ID, which Eve reports. */
export function conductorModelLabel(providerModelId: string): string {
  return reportedConductorModel(providerModelId)?.label ?? providerModelId;
}

/** Services connected with an API key saved in providers.json. */
export const keyProviders = {
  anthropic: { name: "Anthropic", keyPrefix: "sk-ant-" },
  openrouter: { name: "OpenRouter", keyPrefix: "sk-or-v1-" },
  opencodeGo: { name: "OpenCode Go", keyPrefix: "" },
  tripo: { name: "Tripo", keyPrefix: "tsk_" },
} as const;

export type KeyProvider = keyof typeof keyProviders;

/** A model server the person saved, as the window sees it: its key stays in the main process. */
export type SavedEndpoint = { name: string; baseUrl: string; hasKey: boolean };

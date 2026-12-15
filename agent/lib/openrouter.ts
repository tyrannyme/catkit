import { currentInvocation } from "../../src/engine/context.ts";
import type { OpenRouterImageModel } from "../../src/shared/image-models.ts";
import { savedProviderSettings } from "./provider-settings.ts";

export function openRouterKey(): string {
  if (process.env.OPENROUTER_API_KEY?.startsWith("sk-or-v1-"))
    return process.env.OPENROUTER_API_KEY;
  const saved = savedProviderSettings().openrouterKey;
  if (saved?.startsWith("sk-or-v1-")) return saved;
  throw new Error(
    "Configure OpenRouter in CatKit’s settings under Connections, or set OPENROUTER_API_KEY before starting it.",
  );
}

export async function openRouter(pathname: string, options: RequestInit = {}): Promise<unknown> {
  const key = openRouterKey();
  options.signal?.throwIfAborted();
  // Only what is posted is paid for. The answer's reader says what it cost.
  const charge = options.method === "POST" ? currentInvocation()?.charge : undefined;
  charge?.sent();
  const response = await fetch(`https://openrouter.ai/api/v1/${pathname}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      ...options.headers,
    },
    signal: options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(180_000)])
      : AbortSignal.timeout(180_000),
  });
  if (response.status >= 400 && response.status < 500) charge?.cost(0);
  const data = (await response.json()) as { error?: { message?: string } };
  if (response.status === 401)
    throw new Error(
      "OpenRouter rejected the configured API key. Update it in CatKit’s settings under Connections.",
    );
  if (!response.ok)
    throw new Error(data.error?.message ?? `OpenRouter returned HTTP ${response.status}.`);
  return data;
}

export async function imageModels(signal?: AbortSignal): Promise<OpenRouterImageModel[]> {
  const data = (await openRouter("images/models", signal ? { signal } : {})) as {
    data: OpenRouterImageModel[];
  };
  return data.data;
}

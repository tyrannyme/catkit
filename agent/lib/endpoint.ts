import { CatkitError } from "../../src/shared/errors.ts";
import { savedProviderSettings, type Endpoint } from "./provider-settings.ts";

export function savedEndpoint(name: string): Endpoint {
  const endpoint = savedProviderSettings().endpoints?.[name];
  if (endpoint) return endpoint;
  throw new CatkitError(
    "missing",
    `No model provider called ${name} is set up in CatKit’s settings under Connections.`,
    `Add it there, or run \`catkit settings set endpoints.${name} http://localhost:11434/v1\` with its address.`,
  );
}

/** Answers from an endpoint, with what went wrong in words when there is none. */
export async function askEndpoint(
  name: string,
  { baseUrl, key }: Endpoint,
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(input, init);
  } catch (error) {
    const { name: kind, cause } = error as Error;
    const code = kind === "TimeoutError" ? "ETIMEDOUT" : (cause as { code?: unknown })?.code;
    if (!code) throw error;
    // The code makes the model call wait for a server that is still starting.
    throw Object.assign(
      new Error(
        `Nothing answers at ${baseUrl}. Start ${name}’s server, or change its address in CatKit’s settings under Connections.`,
      ),
      { code },
    );
  }
  if (response.status === 401)
    throw new Error(
      `${name} ${key ? "rejected the saved API key" : "asks for an API key"}. Set it in CatKit’s settings under Connections.`,
    );
  return response;
}

/** The models an endpoint says it has, by its own names for them. */
export async function endpointModels(name: string, endpoint = savedEndpoint(name)) {
  const response = await askEndpoint(name, endpoint, `${endpoint.baseUrl}/models`, {
    headers: {
      "User-Agent": "CatKit",
      ...(endpoint.key && { Authorization: `Bearer ${endpoint.key}` }),
    },
    signal: AbortSignal.timeout(10_000),
  });
  const list = response.ok
    ? ((await response.json().catch(() => null)) as { data?: { id?: unknown }[] } | null)
    : null;
  if (!Array.isArray(list?.data))
    throw new Error(
      `${endpoint.baseUrl} answers, but not as an OpenAI-compatible server (HTTP ${response.status}). Check the address.`,
    );
  return list.data.flatMap(({ id }) => (typeof id === "string" ? [id] : [])).sort();
}

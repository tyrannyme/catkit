import path from "node:path";
import { damagedFile, readDisposable, readJson, writeJson } from "../../src/main/json-file.ts";
import { withFileLock } from "../../src/main/pack-lock.ts";
import { CatkitError } from "../../src/shared/errors.ts";

/** Where the person's keys and profile are. The engine names it: a library elsewhere has none beside it. */
export function userFolder(): string | undefined {
  const { CATKIT_SETTINGS_DIR, CATKIT_DATA_DIR } = process.env;
  return CATKIT_SETTINGS_DIR ?? (CATKIT_DATA_DIR && path.dirname(CATKIT_DATA_DIR));
}

/** An OpenAI-compatible address the person saved, such as Ollama's. A local one needs no key. */
export interface Endpoint {
  baseUrl: string;
  key?: string;
}

/** Keys and addresses saved from CatKit's settings. */
export interface ProviderSettings {
  openrouterKey?: string;
  opencodeGoKey?: string;
  anthropicKey?: string;
  tripoKey?: string;
  /** By the name that stands before the slash in a model ID: `ollama/…`. */
  endpoints?: Record<string, Endpoint>;
}

const fileIn = (folder: string) => path.join(folder, "providers.json");

/** Without them, or with a file that can't be read, no provider is connected. */
export function savedProviderSettings(folder = userFolder()): ProviderSettings {
  return (folder && readDisposable<ProviderSettings>(fileIn(folder))) || {};
}

/** The same, but a damaged file is an error. */
export function checkProviderSettings(folder: string): ProviderSettings {
  const next = "Correct that file, or delete it and connect your providers again.";
  const saved = readJson<unknown>(fileIn(folder), next) ?? {};
  if (typeof saved !== "object" || Array.isArray(saved))
    throw damagedFile(fileIn(folder), "it holds no settings", next);
  return saved;
}

/** Holds the file from reading to replacing it, since other CatKits save to it too. */
const locked = <T>(folder: string, change: () => T): T =>
  withFileLock(`${fileIn(folder)}.lock`, change);

/** Refuses to write over a damaged file, which may still hold the person's keys. */
export function saveProviderSettings(folder: string, change: ProviderSettings): void {
  locked(folder, () => writeJson(fileIn(folder), { ...checkProviderSettings(folder), ...change }));
}

/** The providers CatKit and Eve already name in model IDs. */
const takenNames = ["codex", "openai", "anthropic", "opencode-go"];

/** Saves an endpoint under its name, or with no address removes it. Returns the name as saved. */
export function saveEndpoint(
  folder: string,
  givenName: string,
  address: string | null,
  key?: string,
): string {
  const name = givenName.trim().toLowerCase().replace(/\s+/g, "-");
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name) || takenNames.includes(name))
    throw new CatkitError(
      "bad_input",
      takenNames.includes(name)
        ? `${name} is already a provider's name.`
        : "Give the endpoint a short name of letters, digits and dashes.",
      "Choose a name such as ollama; it stands before the slash in a model ID.",
    );
  locked(folder, () => {
    const { [name]: saved, ...endpoints } = savedProviderSettings(folder).endpoints ?? {};
    if (address?.trim()) {
      const baseUrl = endpointUrl(address);
      // A key is only ever sent to the address it was given for.
      const kept = key?.trim() || (saved?.baseUrl === baseUrl ? saved.key : undefined);
      endpoints[name] = { baseUrl, ...(kept && { key: kept }) };
    }
    saveProviderSettings(folder, { endpoints });
  });
  return name;
}

/** The base URL in what the person typed. Servers that speak this API serve it under `/v1`. */
function endpointUrl(address: string): string {
  const url = URL.parse(address.trim());
  if (!url || !/^https?:$/.test(url.protocol))
    throw new CatkitError(
      "bad_input",
      `${address.trim()} isn't a web address.`,
      "Give the server's address with http:// or https://, such as http://localhost:11434/v1.",
    );
  const folder = url.pathname.replace(/\/+$/, "").replace(/\/(?:chat\/completions|models)$/, "");
  return `${url.origin}${folder || "/v1"}`;
}

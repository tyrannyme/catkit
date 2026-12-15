import path from "node:path";
import { z } from "zod";
import { unchosen } from "../../agent/lib/agent-roles.ts";
import { saveEndpoint, savedProviderSettings } from "../../agent/lib/provider-settings.ts";
import { damagedFile, readJson, writeJson } from "../main/json-file.ts";
import { withFileLock } from "../main/pack-lock.ts";
import { roleChoice, type MessageRoles } from "../shared/agent-setup.ts";
import { CatkitError } from "../shared/errors.ts";
import { conductorModels, knownConductorModel } from "../shared/models.ts";

const settingsSchema = z.object({
  review: z
    .object({
      by: z.enum(["agent", "model", "person", "off"]).default("agent"),
      /** The model that reviews with `by: "model"`. */
      model: z.string().nullable().default(null),
    })
    .prefault({}),
  paid: z
    .object({
      mode: z.enum(["ask", "allow", "off"]).default("ask"),
      dailyLimitUsd: z.number().min(0).nullable().default(null),
    })
    .prefault({}),
  images: z.object({ model: z.string().nullable().default(null) }).prefault({}),
  blender: z
    // Without a number the engine goes by the machine: see blender-room.ts.
    .object({ workers: z.number().int().min(1).max(8).nullable().default(null) })
    .prefault({}),
});
export type Settings = z.infer<typeof settingsSchema>;

const fileIn = (userData: string) => path.join(userData, "settings.json");

/** The file as it is, with whatever a newer CatKit keeps in it; undefined without one. */
function savedSettings(userData: string): Record<string, unknown> | undefined {
  const file = fileIn(userData);
  const next = "Correct that file, or delete it to go back to the defaults.";
  const saved = readJson<Record<string, unknown>>(file, next);
  if (saved === undefined) return undefined;
  const { error } = settingsSchema.safeParse(saved);
  if (error) throw damagedFile(file, z.prettifyError(error), next);
  return saved;
}

/** The person's settings, shared by every library of theirs. */
export const readSettings = (userData: string): Settings =>
  settingsSchema.parse(savedSettings(userData) ?? {});

/** The settings as the agent's tools read their roles. Outside reviewers take over in `openReview`. */
export function rolesFor(settings: Settings, by = settings.review.by): MessageRoles {
  const model = knownConductorModel(settings.review.model);
  if (by === "model" && !model)
    throw new CatkitError(
      "missing",
      "No model CatKit can use is chosen to review with.",
      `Review it yourself with by: agent, or have the person run \`catkit settings set review.model MODEL\` with one of ${conductorModels.map(({ id }) => id).join(", ")}, or any other as provider/name.`,
    );
  return {
    ...unchosen,
    skipReview: by === "off",
    ...(by === "model" && model && { reviewer: roleChoice(model) }),
    ...(settings.images.model && { images: { model: settings.images.model } }),
  };
}

/** The addresses of the person's own model servers, by name. Their keys stay where they are. */
export const endpointAddresses = (userData: string): Record<string, string> =>
  Object.fromEntries(
    Object.entries(savedProviderSettings(userData).endpoints ?? {}).map(([name, { baseUrl }]) => [
      name,
      baseUrl,
    ]),
  );

/**
 * Sets one setting by its dotted name, such as `paid.mode`. Engines of other libraries share the
 * file, so it is read, checked and replaced under one lock: no change undoes another.
 */
export const changeSetting = (userData: string, name: string, given: unknown): Settings =>
  withFileLock(`${fileIn(userData)}.lock`, () => change(userData, name, given));

function change(userData: string, name: string, given: unknown): Settings {
  // How a shell writes it.
  const value = given === "null" ? null : given;
  const settings = readSettings(userData) as unknown as Record<string, Record<string, unknown>>;
  const [group = "", key = ""] = name.split(".");
  if (group === "endpoints") {
    saveEndpoint(userData, key, value === null ? null : String(value));
    return readSettings(userData);
  }
  if (!settings[group] || !Object.hasOwn(settings[group], key))
    throw new CatkitError(
      "bad_input",
      `There is no setting ${JSON.stringify(name)}.`,
      `Use one of ${Object.entries(settings)
        .flatMap(([group, keys]) => Object.keys(keys).map((key) => `${group}.${key}`))
        .join(", ")}, or endpoints.NAME with the address of a model server.`,
    );
  settings[group][key] = value;
  const parsed = settingsSchema.safeParse(settings);
  if (!parsed.success)
    throw new CatkitError("bad_input", `${name}: ${parsed.error.issues[0]!.message}`);
  if (parsed.data.paid.mode === "allow" && parsed.data.paid.dailyLimitUsd === null)
    throw new CatkitError(
      "bad_input",
      "Paid work can only be allowed up to a daily limit, and none is set.",
      "Run `catkit settings set paid.dailyLimitUsd 5` first, with the limit you want.",
    );
  const saved = savedSettings(userData) ?? {};
  writeJson(fileIn(userData), {
    ...saved,
    [group]: { ...(saved[group] as object | undefined), [key]: value },
  });
  return parsed.data;
}

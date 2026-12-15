import fs from "node:fs";
import path from "node:path";
import { writeJson } from "./json-file.ts";
import { withFileLock } from "./pack-lock.ts";
import { cleanUserProfile, type UserProfile } from "../shared/user-profile.ts";

/** The profile lives beside providers.json, outside any one pack. */
function profilePath(userData: string): string {
  return path.join(userData, "profile.json");
}

/** Reads the saved profile; the agent finds it from its pack data directory. */
export function readUserProfile(userData?: string): UserProfile {
  const dataDir = process.env.CATKIT_DATA_DIR;
  const directory =
    userData ?? process.env.CATKIT_SETTINGS_DIR ?? (dataDir ? path.dirname(dataDir) : undefined);
  if (!directory) return {};
  try {
    return cleanUserProfile(JSON.parse(fs.readFileSync(profilePath(directory), "utf8")));
  } catch {
    return {};
  }
}

export function saveUserProfile(userData: string, input: UserProfile): UserProfile {
  const profile = cleanUserProfile(input);
  const file = profilePath(userData);
  withFileLock(`${file}.lock`, () => writeJson(file, profile));
  return profile;
}

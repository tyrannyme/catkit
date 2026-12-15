import path from "node:path";
import { readDisposable, writeJson } from "./json-file.ts";

// An AppImage or an unpacked zip can be anywhere, so the app says where when it opens.
const fileIn = (userData: string) => path.join(userData, "app.json");

export const rememberApp = (userData: string, program: string): void =>
  writeJson(fileIn(userData), { program });

export const installedApp = (userData: string): string | undefined =>
  readDisposable<{ program?: string }>(fileIn(userData))?.program;

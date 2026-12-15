import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Whether the Codex login Eve runs with (eve.ts sets CODEX_HOME to ~/.codex) exists:
 * Codex writes auth.json there once it has signed in.
 */
export function codexSignedIn(home = os.homedir()): boolean {
  return fs.existsSync(path.join(home, ".codex", "auth.json"));
}

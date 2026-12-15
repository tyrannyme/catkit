import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Place } from "../engine/client.ts";
import { studioWindow } from "../engine/renderer.ts";
import { leaveAppImageEnvironment, runningAppImage } from "../main/app-image.ts";
import { installedApp } from "../main/installed-app.ts";
import { CatkitError, type ErrorInfo } from "../shared/errors.ts";

const startLimit = 60_000;

/** The app's program: this one, when the command runs from the app, or the one last opened here. */
function appProgram(userData: string): string | undefined {
  if (process.versions.electron) return runningAppImage() ?? process.execPath;
  const usual = path.join(process.env.LOCALAPPDATA ?? "", "Programs", "catkit", "catkit.exe");
  return [installedApp(userData), usual].find((file) => file && fs.existsSync(file));
}

type Answer = { ok: true; pack?: string } | { ok: false; error: ErrorInfo };

/** Asks the open window, if there is one, to come up and show the pack. */
async function askWindow({ library, userData }: Place, pack?: string): Promise<Answer | undefined> {
  const window = studioWindow(userData);
  if (!window) return undefined;
  const response = await fetch(`${window.origin}/open`, {
    method: "POST",
    headers: { authorization: `Bearer ${window.token}` },
    body: JSON.stringify({ library, pack }),
    signal: AbortSignal.timeout(5_000),
  }).catch(() => undefined);
  // Another program may have the port of a window that closed; it doesn't know the token.
  return response?.headers.get("content-type") === "application/json" && response.status !== 401
    ? ((await response.json()) as Answer)
    : undefined;
}

/** Brings the app up on a pack, starting it if it isn't open. */
export async function openApp(place: Place, pack?: string): Promise<{ opened: string }> {
  let answer = await askWindow(place, pack);
  if (!answer) {
    const program = appProgram(place.userData);
    if (!program)
      throw new CatkitError(
        "missing",
        "The CatKit app isn't installed here, or was never opened.",
        "Get it from https://catkit.tyranny.me and open it once. Everything but the app's window works without it.",
      );
    leaveAppImageEnvironment();
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      CATKIT_LIBRARY: place.library,
      CATKIT_USER_DATA: place.userData,
    };
    delete env.ELECTRON_RUN_AS_NODE;
    const app = spawn(program, [], { detached: true, stdio: "ignore", env, cwd: os.homedir() });
    let failed: string | undefined;
    app.once("error", (error) => (failed = error.message));
    // It ends well when another has the profile: one that still opens, or opens again once it closed.
    app.once("exit", (code) => {
      if (code !== 0) failed = `It ended with code ${code}.`;
    });
    app.unref();
    const deadline = Date.now() + startLimit;
    while (!(answer = await askWindow(place, pack))) {
      if (failed || Date.now() > deadline)
        throw new CatkitError(
          "failed",
          `The CatKit app didn't open. ${failed ?? "It gave no answer for a minute."}`,
          `Start ${program} yourself to see why.`,
        );
      await delay(200);
    }
  }
  if (!answer.ok) {
    const { code, message, next, details } = answer.error;
    throw new CatkitError(code, message, next, details);
  }
  return { opened: answer.pack ?? "CatKit" };
}

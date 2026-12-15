import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * The AppImage file this process runs from. APPIMAGE alone doesn't prove it: a program
 * started from another AppImage, such as a terminal or an editor, inherits that one's.
 */
export function runningAppImage(
  env: NodeJS.ProcessEnv = process.env,
  executable = process.execPath,
): string | undefined {
  const { APPDIR, APPIMAGE } = env;
  if (!APPDIR || !APPIMAGE || !fs.existsSync(APPDIR)) return undefined;
  return path.dirname(fs.realpathSync(executable)) === fs.realpathSync(APPDIR)
    ? APPIMAGE
    : undefined;
}

/**
 * The AppImage launcher puts its mounted folder first in these lists. Blender and other
 * programs CatKit starts must not load CatKit's libraries, which vanish when it quits.
 */
export function leaveAppImageEnvironment(env: NodeJS.ProcessEnv = process.env): void {
  const { APPDIR } = env;
  if (!APPDIR) return;
  for (const name of ["PATH", "LD_LIBRARY_PATH", "XDG_DATA_DIRS", "GSETTINGS_SCHEMA_DIR"]) {
    const kept = env[name]
      ?.split(":")
      .filter((folder) => folder && folder !== APPDIR && !folder.startsWith(`${APPDIR}/`));
    if (kept?.length) env[name] = kept.join(":");
    else delete env[name];
  }
}

/** Whether an update can take the AppImage's place. */
export function canReplace(appImage: string): boolean {
  try {
    fs.accessSync(path.dirname(appImage), fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** Puts the update in the AppImage's place in one step: a full disk leaves the old one working. */
export function replaceAppImage(appImage: string, update: string): void {
  const next = `${appImage}.update`;
  try {
    fs.copyFileSync(update, next);
    fs.chmodSync(next, 0o755);
    fs.renameSync(next, appImage);
  } finally {
    fs.rmSync(next, { force: true });
  }
  fs.rmSync(update, { force: true });
}

/**
 * Opens the AppImage again once this process ends. Electron's own relaunch helper runs from
 * the mounted AppImage, which goes away when CatKit exits and takes the helper with it.
 * Bash, which every AppImage launcher needs, first closes the descriptors it inherits from
 * Electron, such as the DevTools socket and the GPU.
 */
export function reopenAfterExit(appImage: string, args = process.argv.slice(1)): void {
  const script = `for fd in /proc/$$/fd/*; do
      fd="\${fd##*/}"
      if [ "$fd" -gt 2 ]; then exec {fd}>&-; fi
    done
    while kill -0 "$0" 2>/dev/null; do sleep 0.1; done
    exec "$@"`;
  spawn("bash", ["-c", script, String(process.pid), appImage, ...args], {
    detached: true,
    stdio: "ignore",
  }).unref();
}

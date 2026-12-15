import { execFile, type ChildProcess } from "node:child_process";

/** Stop only an owned child and its descendants, including Eve's dev server. */
export function terminateProcessTree(child: ChildProcess): Promise<void> {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  if (process.platform === "win32") {
    return new Promise((resolve) => {
      execFile(
        "taskkill.exe",
        ["/PID", String(child.pid), "/T", "/F"],
        { windowsHide: true },
        () => {
          if (child.exitCode === null && child.signalCode === null && !child.killed) child.kill();
          resolve();
        },
      );
    });
  }
  const group = -child.pid;
  try {
    process.kill(group, "SIGTERM");
  } catch {
    if (!child.killed) child.kill("SIGTERM");
    return Promise.resolve();
  }
  return waitForGroupExit(group);
}

const groupAlive = (group: number) => {
  try {
    process.kill(group, 0);
    return true;
  } catch {
    return false;
  }
};

/** Resolve once every process in the group has exited, forcing it after a grace period. */
async function waitForGroupExit(group: number): Promise<void> {
  const started = Date.now();
  let forced = false;
  while (groupAlive(group) && Date.now() - started < 10_000) {
    if (!forced && Date.now() - started > 5_000) {
      forced = true;
      try {
        process.kill(group, "SIGKILL");
      } catch {
        return;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

import type { ChildProcess } from "node:child_process";
import os from "node:os";

const { PRIORITY_BELOW_NORMAL, PRIORITY_LOW } = os.constants.priority;

/**
 * Lets whatever else the computer does go before a program CatKit runs in the background. On an
 * idle computer it is as fast as ever. Call it at once: on Linux only what the program starts
 * after it, threads included, takes the priority over.
 */
export function lowerPriority(child: ChildProcess): void {
  if (!child.pid) return;
  try {
    // Windows hardly runs its lowest class while anything else does.
    os.setPriority(child.pid, process.platform === "win32" ? PRIORITY_BELOW_NORMAL : PRIORITY_LOW);
  } catch {
    // It has ended already, which is for whoever started it to notice.
  }
}

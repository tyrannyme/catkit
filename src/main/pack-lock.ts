import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CatkitError } from "../shared/errors.ts";

const held = new Set<string>();
const sleeper = new Int32Array(new SharedArrayBuffer(4));

export function assertFileLockHeld(file: string): void {
  if (!held.has(path.resolve(file))) throw new Error("Pack mutation requires a write lock");
}

/**
 * When a process started, in the kernel's clock ticks since boot (field 22 of
 * `/proc/<pid>/stat`). Linux only: elsewhere there is nothing to read, and a reused
 * PID cannot be told apart from the original.
 */
export function processStartTime(pid: number): string | undefined {
  if (process.platform !== "linux") return undefined;
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    // The command name (field 2) may hold spaces and parentheses; the rest start after its last ")".
    return stat
      .slice(stat.lastIndexOf(")") + 2)
      .split(" ")[19]
      ?.trim();
  } catch {
    return undefined;
  }
}

/**
 * This process's PID namespace, time namespace and boot (Linux): a lock's PID means
 * the same process only within all three.
 */
function processWorld(): { ns: string; boot: string; time: string | undefined } | undefined {
  if (process.platform !== "linux") return undefined;
  try {
    return {
      ns: /\[(\d+)\]/.exec(fs.readlinkSync("/proc/self/ns/pid"))?.[1] ?? "",
      boot: fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim(),
      time: timeNamespace(),
    };
  } catch {
    return undefined;
  }
}

/** Absent on kernels without time namespaces (before 5.6). */
function timeNamespace(): string | undefined {
  try {
    return /\[(\d+)\]/.exec(fs.readlinkSync("/proc/self/ns/time"))?.[1];
  } catch {
    return undefined;
  }
}

/** This machine's name, as one token. Two machines sharing a disk can't judge each other's PIDs. */
const hostName = () => os.hostname().replace(/\s+/g, "_") || "unknown";

/** This process as a lock file names it, for `lockOwner` to judge later. */
export function ownerContents(): string {
  const start = processStartTime(process.pid);
  const world = processWorld();
  return [
    // Tells this lock apart from the same process's next one.
    `lock=${randomUUID()}`,
    `pid=${process.pid}`,
    ...(start ? [`start=${start}`] : []),
    `host=${hostName()}`,
    ...(world?.ns && world.boot
      ? [`pidns=${world.ns}`, `boot=${world.boot}`, ...(world.time ? [`timens=${world.time}`] : [])]
      : []),
    // Last, so contents cut short by a writer that died mid-write never look complete.
    "end=1",
    "",
  ].join("\n");
}

const field = (contents: string, name: string) =>
  new RegExp(`^${name}=(\\S+)$`, "m").exec(contents)?.[1];

/**
 * What became of the writer a lock file names. It is "gone" only when that is certain: its
 * process no longer exists, or (Linux) a process with that PID started at a different time,
 * so the PID was reused. One that can't be judged is "unknown", and its lock stays: a paused
 * writer must not resume after another has taken ownership. The lock must be complete (its `end=1`
 * line) and name this machine. On Linux it must also name this reader's PID namespace,
 * time namespace and boot, or its PID means nothing here; elsewhere a lock that names
 * any of them is never judged.
 */
export function lockOwner(contents: string): "gone" | "running" | "unknown" {
  // Not written in full: its writer may be mid-write, or died while writing.
  if (!/^end=1$/m.test(contents)) return "unknown";
  // Another machine sharing the disk: its PIDs say nothing here.
  if (field(contents, "host") !== hostName()) return "unknown";
  const pid = Number(field(contents, "pid"));
  if (!Number.isSafeInteger(pid) || pid <= 0) return "unknown";
  const namespaced = ["pidns", "boot", "timens"].some(
    (name) => field(contents, name) !== undefined,
  );
  if (process.platform === "linux") {
    // Another container or an earlier boot: its PIDs can't be checked from here.
    const world = processWorld();
    if (!world?.ns || !world.boot) return "unknown";
    if (
      field(contents, "pidns") !== world.ns ||
      field(contents, "boot") !== world.boot ||
      field(contents, "timens") !== world.time
    )
      return "unknown";
  } else if (namespaced) {
    // Written on Linux; this platform can't tell whether its PIDs are ours.
    return "unknown";
  }
  try {
    process.kill(pid, 0);
  } catch (error) {
    // EPERM: the process exists but belongs to someone else, so it may be the writer.
    return (error as NodeJS.ErrnoException).code === "ESRCH" ? "gone" : "running";
  }
  // Alive. Only Linux can say it is a different process than the one that took the lock.
  const recorded = field(contents, "start");
  const current = processStartTime(pid);
  return recorded && current && recorded !== current ? "gone" : "running";
}

export const lockOwnerGone = (contents: string): boolean => lockOwner(contents) === "gone";

/** The window tries a save again when its error says "Pack is busy". */
function busy(lock: string): CatkitError {
  const contents = readOrUndefined(lock) ?? "";
  if (lockOwner(contents) === "running") {
    const pid = field(contents, "pid");
    return new CatkitError(
      "busy",
      `Pack is busy: process ${pid} is saving to it.`,
      `Try again in a moment. If that process hangs, end it, and the next save clears its lock, ${lock}.`,
    );
  }
  return new CatkitError(
    "busy",
    `Pack is busy: ${lock} says that another CatKit is saving to it, and can't be checked from here.`,
    "Try again in a moment. If it stays, close every CatKit window, run `catkit stop`, and then delete that file.",
  );
}

/** Errors from `link` on a filesystem without hard links (exFAT/FAT, some SMB/NFS). */
export const LINK_UNSUPPORTED = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EISDIR"]);

/**
 * Create `file` with `contents`, failing if it exists. Where hard links work it never
 * exists without them. Where they don't, it is created and then written, so a writer
 * that dies in between leaves it incomplete; `lockOwnerGone` never judges such a file.
 */
function createWith(file: string, contents: string): boolean {
  const temp = `${file}.${process.pid}-${Math.random().toString(36).slice(2)}.tmp`;
  fs.writeFileSync(temp, contents, { mode: 0o600 });
  try {
    try {
      fs.linkSync(temp, file);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EEXIST") return false;
      if (!code || !LINK_UNSUPPORTED.has(code)) throw error;
    }
    return createInPlace(file, contents);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function createInPlace(file: string, contents: string): boolean {
  let fd: number;
  try {
    fd = fs.openSync(file, "wx", 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
  let written = false;
  try {
    fs.writeFileSync(fd, contents);
    written = true;
    return true;
  } finally {
    fs.closeSync(fd);
    // Ours, since it did not exist: don't leave a lock that can never be judged.
    if (!written) fs.rmSync(file, { force: true });
  }
}

const readOrUndefined = (file: string) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
};

/**
 * Remove `file` if the process it names is certainly gone: "cleared" when the file is
 * gone afterwards, so the caller may create it again; "contested" while another
 * waiter is clearing it; "kept" when its owner may be alive.
 *
 * Removal is serialized per stale instance: the breaker first creates
 * `<file>.break-<digest of its contents>`. Only a holder of that guard may remove the
 * file while it holds those contents, and their owner is dead, so the file can't
 * change between the check and the unlink: a waiter that judged it stale too finds the
 * guard, and one that comes later finds the file gone or replaced. A guard whose own
 * breaker died is judged and removed the same way.
 */
function removeIfOwnerGone(file: string): "cleared" | "contested" | "kept" {
  const contents = readOrUndefined(file);
  if (contents === undefined) return fs.existsSync(file) ? "kept" : "cleared";
  if (!lockOwnerGone(contents)) return "kept";
  const guard = `${file}.break-${createHash("sha256").update(contents).digest("hex").slice(0, 16)}`;
  if (!createWith(guard, ownerContents())) {
    // Another waiter is clearing it, or died doing so.
    if (removeIfOwnerGone(guard) !== "cleared" || !createWith(guard, ownerContents()))
      return "contested";
  }
  try {
    // Otherwise it is gone already, or a writer took it after another waiter cleared it.
    if (readOrUndefined(file) === contents) fs.unlinkSync(file);
    return "cleared";
  } finally {
    fs.rmSync(guard, { force: true });
  }
}

/**
 * Clear what dead writers left beside `lock`: temp files and break guards whose
 * recorded owner is certainly gone, by the same rules as the lock itself. Best effort.
 */
function sweepLeftovers(lock: string): void {
  try {
    const directory = path.dirname(lock);
    const prefix = `${path.basename(lock)}.`;
    for (const name of fs.readdirSync(directory)) {
      if (!name.startsWith(prefix)) continue;
      const leftover = path.join(directory, name);
      if (name.endsWith(".tmp")) {
        // Its name is unique to the process that made it, so a dead owner's is safe to remove.
        const contents = readOrUndefined(leftover);
        if (contents !== undefined && lockOwnerGone(contents)) fs.rmSync(leftover, { force: true });
      } else if (name.includes(".break-")) {
        removeIfOwnerGone(leftover);
      }
    }
  } catch {
    // Leftovers are harmless; the lock itself is already ours.
  }
}

/** Remove our lock if it is still ours. Never throws: the transaction's outcome stands. */
function release(lock: string, mine: string): void {
  try {
    const current = readOrUndefined(lock);
    if (current === mine) fs.rmSync(lock, { force: true });
    else if (current !== undefined)
      console.warn(`Pack lock ${lock} now belongs to another writer; left in place.`);
    else if (fs.existsSync(lock))
      console.warn(`Pack lock ${lock} could not be read; left in place.`);
    else console.warn(`Pack lock ${lock} was removed while held.`);
  } catch (error) {
    console.error(`Could not remove pack lock ${lock}:`, error);
  }
}

/**
 * Serialize synchronous read/modify/write transactions across CatKit and Eve.
 * The settings, the keys and the spending have locks of their own, beside their files.
 * Nested mutations in this process reuse the lock; never pass an async callback.
 * Locks live outside pack directories and are never stolen by age: a suspended
 * writer must not resume after a second writer has taken ownership. The file names
 * its writer's PID and machine (and, on Linux, when that process started, its PID and
 * time namespaces and the boot). A waiter that times out clears the lock only if that
 * writer is certainly gone (`lockOwnerGone`): its process no longer exists, or the PID
 * now belongs to a process that started later. Waiters clear it one at a time
 * (`removeIfOwnerGone`). Any other lock stays, and the error says whether its writer runs.
 *
 * A waiter whose lock changes hands starts its wait afresh each time, since the
 * writers are making progress, but never waits past twice `timeoutMs` in all: this
 * blocks the main thread. A lock that never changes hands times out at `timeoutMs`.
 */
export function withFileLock<T>(file: string, mutate: () => T, timeoutMs = 5_000): T {
  const lock = path.resolve(file);
  if (held.has(lock)) return mutate();
  const unlock = acquireFileLock(lock, timeoutMs);
  try {
    held.add(lock);
    return mutate();
  } finally {
    held.delete(lock);
    unlock();
  }
}

/** Across an await, other calls in this process must wait too. Only synchronous locks nest. */
export function acquireFileLock(file: string, timeoutMs = 0): () => void {
  const lock = path.resolve(file);
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const mine = ownerContents();
  const hardDeadline = performance.now() + 2 * timeoutMs;
  let deadline = performance.now() + timeoutMs;
  let waitingOn = readOrUndefined(lock);
  let contested = 0;
  const restart = () => {
    deadline = Math.min(performance.now() + timeoutMs, hardDeadline);
  };
  while (!createWith(lock, mine)) {
    const current = readOrUndefined(lock);
    if (current !== undefined && current !== waitingOn) {
      // Another writer has the lock now, after the one this waited on. (A lock released
      // between attempts is not a change of hands.) Under contention this happens many
      // times a second, so it isn't counted: only the hard deadline bounds it.
      if (waitingOn !== undefined) restart();
      waitingOn = current;
    }
    const remaining = deadline - performance.now();
    if (remaining > 0) {
      Atomics.wait(sleeper, 0, 0, Math.min(25, remaining));
      continue;
    }
    const stale = removeIfOwnerGone(lock);
    if (stale === "cleared") continue;
    // Another waiter is clearing a dead writer's lock, which takes moments.
    if (stale === "contested" && contested++ < 3 && performance.now() < hardDeadline) {
      restart();
      continue;
    }
    throw busy(lock);
  }
  sweepLeftovers(lock);
  return () => release(lock, mine);
}

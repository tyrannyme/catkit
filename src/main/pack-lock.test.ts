import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import { CatkitError } from "../shared/errors.ts";
import { withFileLock, assertFileLockHeld, processStartTime } from "./pack-lock.ts";
import { createPack, getPack, updatePack } from "./store.ts";

const storeUrl = new URL("./store.ts", import.meta.url).href;
const lockUrl = new URL("./pack-lock.ts", import.meta.url).href;

async function waitFor(file: string): Promise<void> {
  const deadline = performance.now() + 10_000;
  while (!fs.existsSync(file)) {
    if (performance.now() > deadline) throw new Error(`Timed out waiting for ${file}`);
    await delay(10);
  }
}

function child(source: string, directory: string): ChildProcess {
  return spawn(process.execPath, ["--input-type=module", "-e", source], {
    env: { ...process.env, CATKIT_DATA_DIR: directory },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function succeeded(process: ChildProcess): Promise<void> {
  let stderr = "";
  process.stderr!.on("data", (data) => (stderr += data));
  const [code] = await once(process, "exit");
  assert.equal(code, 0, stderr);
}

test("actual independent store writers retain both edits when one pauses after reading", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-race-"));
  const previous = process.env.CATKIT_DATA_DIR;
  process.env.CATKIT_DATA_DIR = directory;
  const children: ChildProcess[] = [];
  try {
    const pack = createPack("original");
    const ready = path.join(directory, "read-ready");
    const release = path.join(directory, "release");
    const first = child(
      `
      import fs from 'node:fs';
      import { updatePack } from ${JSON.stringify(storeUrl)};
      const read = fs.readFileSync;
      fs.readFileSync = function(file, ...args) {
        const result = read.call(this, file, ...args);
        if (String(file).endsWith('/pack.json') || String(file).endsWith('\\\\pack.json')) {
          fs.writeFileSync(${JSON.stringify(ready)}, 'ready');
          while (!fs.existsSync(${JSON.stringify(release)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10);
        }
        return result;
      };
      updatePack(${JSON.stringify(pack.id)}, {styleNotes:'agent style'});
    `,
      directory,
    );
    children.push(first);
    const firstDone = succeeded(first);
    await waitFor(ready);
    const started = path.join(directory, "second-blocked");
    const second = child(
      `
      import fs from 'node:fs';
      import { updatePack } from ${JSON.stringify(storeUrl)};
      const link = fs.linkSync;
      fs.linkSync = function(from, file, ...args) {
        try { return link.call(this, from, file, ...args); }
        catch (error) {
          if (String(file).endsWith('.lock') && error.code === 'EEXIST')
            fs.writeFileSync(${JSON.stringify(started)}, 'blocked');
          throw error;
        }
      };
      updatePack(${JSON.stringify(pack.id)}, {name:'UI rename'});
    `,
      directory,
    );
    children.push(second);
    const secondDone = succeeded(second);
    await waitFor(started);
    assert.equal(second.exitCode, null, "second writer must wait for first transaction");
    fs.writeFileSync(release, "go");
    await Promise.all([firstDone, secondDone]);
    const saved = getPack(pack.id);
    assert.equal(saved.name, "UI rename");
    assert.equal(saved.styleNotes, "agent style");
    assert.deepEqual(fs.readdirSync(path.join(directory, "packs", ".locks")), []);
    assert.equal(
      fs.readdirSync(path.join(directory, "packs", pack.id)).some((name) => name.endsWith(".tmp")),
      false,
    );
  } finally {
    for (const process of children) if (process.exitCode === null) process.kill();
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("lock is reentrant and releases on exceptions", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-lock-"));
  const lock = path.join(directory, "write.lock");
  try {
    assert.throws(() => assertFileLockHeld(lock), /requires a write lock/);
    assert.throws(
      () =>
        withFileLock(lock, () => {
          withFileLock(lock, () => assertFileLockHeld(lock));
          throw new Error("transaction failed");
        }),
      /transaction failed/,
    );
    assert.equal(fs.existsSync(lock), false);
    assert.equal(
      withFileLock(lock, () => 42),
      42,
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("a busy pack is a `busy` error that tells a live writer from one that can't be checked", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-busy-lock-"));
  const lock = path.join(directory, "write.lock");
  const refused = (contents: string) => {
    fs.writeFileSync(lock, contents);
    try {
      withFileLock(lock, () => assert.fail("must not enter"), 30);
    } catch (error) {
      assert.ok(error instanceof CatkitError);
      assert.equal(error.code, "busy");
      // The window tries again when it reads this.
      assert.match(error.message, /Pack is busy/);
      assert.ok(String(error).includes(lock));
      return error;
    }
  };
  try {
    const live = refused(lockFor(process.pid));
    assert.match(live!.message, new RegExp(`process ${process.pid} is saving`));
    assert.doesNotMatch(String(live), /delete/);
    const unknown = refused(lockFor(process.pid).replace(/host=\S+/, "host=another-machine"));
    assert.doesNotMatch(unknown!.message, new RegExp(`process ${process.pid}`));
    assert.match(unknown!.next!, /close every CatKit window, run `catkit stop`, and then delete/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("a lock held by a live writer, or one that can't be read, is never stolen", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-live-lock-"));
  const lock = path.join(directory, "write.lock");
  const start = processStartTime(process.pid);
  try {
    // Old enough that age alone would have made it stale.
    for (const contents of [
      `pid=${process.pid}\n${start ? `start=${start}\n` : ""}`,
      lockFor(process.pid),
      // A writer from before start times were recorded: alive is enough to keep it.
      `pid=${process.pid}\n`,
      "",
      "not a lock\n",
      "pid=0\n",
    ]) {
      fs.writeFileSync(lock, contents);
      fs.utimesSync(lock, new Date(0), new Date(0));
      assert.throws(
        () => withFileLock(lock, () => assert.fail("must not enter"), 30),
        /Pack is busy/,
        JSON.stringify(contents),
      );
      assert.equal(fs.readFileSync(lock, "utf8"), contents);
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("a lock a worker thread holds keeps this process's main thread out", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-lock-worker-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const lock = path.join(directory, "pack.lock");
  const worker = new Worker(
    `import(${JSON.stringify(new URL("./pack-lock.ts", import.meta.url).href)}).then((it) => {
      const { parentPort } = require("node:worker_threads");
      const gate = new Int32Array(new SharedArrayBuffer(4));
      it.withFileLock(${JSON.stringify(lock)}, () => {
        parentPort.postMessage(gate);
        Atomics.wait(gate, 0, 0);
      });
    });`,
    { eval: true },
  );
  const [gate] = (await once(worker, "message")) as [Int32Array];
  assert.throws(() => withFileLock(lock, () => assert.fail("both held it"), 100), {
    code: "busy",
    message: `Pack is busy: process ${process.pid} is saving to it.`,
  });
  Atomics.store(gate, 0, 1);
  Atomics.notify(gate, 0);
  assert.equal(
    withFileLock(lock, () => "ours"),
    "ours",
  );
  await once(worker, "exit");
});

test("a killed owner's lock clears itself", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-crash-lock-"));
  const lock = path.join(directory, "write.lock");
  const ready = path.join(directory, "ready");
  const owner = child(
    `
    import fs from 'node:fs';
    import {withFileLock} from ${JSON.stringify(lockUrl)};
    withFileLock(${JSON.stringify(lock)}, () => {
      fs.writeFileSync(${JSON.stringify(ready)}, 'ready');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    });
  `,
    directory,
  );
  try {
    await waitFor(ready);
    // While the owner lives, a second writer waits and is refused.
    assert.throws(
      () => withFileLock(lock, () => assert.fail("must not enter"), 30),
      /Pack is busy/,
    );
    const stopped = once(owner, "exit");
    owner.kill("SIGKILL");
    await stopped;
    assert.equal(fs.existsSync(lock), true);
    assert.equal(
      withFileLock(lock, () => "recovered", 30),
      "recovered",
    );
    assert.deepEqual(fs.readdirSync(directory).sort(), ["ready"]);
  } finally {
    if (owner.exitCode === null && owner.signalCode === null) owner.kill();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

/** This process's namespaces and boot, as a lock written here records them (Linux). */
function world(): string {
  if (process.platform !== "linux") return "";
  const ns = /\[(\d+)\]/.exec(fs.readlinkSync("/proc/self/ns/pid"))![1];
  const boot = fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
  let time = "";
  try {
    time = `timens=${/\[(\d+)\]/.exec(fs.readlinkSync("/proc/self/ns/time"))![1]}\n`;
  } catch {}
  return `pidns=${ns}\nboot=${boot}\n${time}`;
}

const host = () => `host=${os.hostname().replace(/\s+/g, "_")}\n`;

/** A complete lock for `pid`, as this machine would write it; `extra` replaces the namespace lines. */
const lockFor = (pid: number, extra = world()) => `pid=${pid}\n${host()}${extra}end=1\n`;

/** The PID of a process that has exited. */
async function deadPid(): Promise<number> {
  const gone = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await once(gone, "exit");
  return gone.pid!;
}

test(
  "a reused PID is told apart by its start time on Linux",
  { skip: process.platform === "linux" ? false : "Linux only" },
  () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-reuse-lock-"));
    const lock = path.join(directory, "write.lock");
    try {
      const start = processStartTime(process.pid);
      assert.match(start ?? "", /^\d+$/);
      // Same PID, but the lock records a process that started at another time.
      fs.writeFileSync(
        lock,
        `pid=${process.pid}\nstart=${Number(start) + 1}\n${host()}${world()}end=1\n`,
      );
      assert.equal(
        withFileLock(lock, () => "recovered", 30),
        "recovered",
      );
      assert.equal(fs.existsSync(lock), false);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  },
);

test(
  "a lock from another PID or time namespace, boot or machine, or an incomplete one, is never judged dead",
  { skip: process.platform === "linux" ? false : "Linux only" },
  async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-world-lock-"));
    const lock = path.join(directory, "write.lock");
    const pid = await deadPid();
    const here = world();
    const elsewhere = [
      // Another container: its PIDs say nothing about ours.
      lockFor(pid, here.replace(/pidns=\d+/, "pidns=1")),
      // An earlier boot.
      lockFor(pid, here.replace(/boot=\S+/, "boot=00000000-0000-0000-0000-000000000000")),
      // A time namespace of its own, or none recorded where this one has one.
      ...(here.includes("timens=")
        ? [
            lockFor(pid, here.replace(/timens=\d+/, "timens=1")),
            lockFor(pid, here.replace(/timens=\d+\n/, "")),
          ]
        : []),
      // A lock that records no namespace at all (an earlier version).
      lockFor(pid, ""),
      // A machine sharing the disk.
      lockFor(pid).replace(/host=\S+/, "host=another-machine"),
      lockFor(pid).replace(/host=\S+\n/, ""),
      // Cut short before its end: a writer that died, or is still writing.
      lockFor(pid).replace("end=1\n", ""),
      lockFor(pid).slice(0, 12),
    ];
    try {
      for (const contents of elsewhere) {
        fs.writeFileSync(lock, contents);
        assert.throws(
          () => withFileLock(lock, () => assert.fail("must not enter"), 30),
          /Pack is busy/,
          contents,
        );
        assert.equal(fs.readFileSync(lock, "utf8"), contents);
      }
      fs.writeFileSync(lock, lockFor(pid));
      assert.equal(
        withFileLock(lock, () => "recovered", 30),
        "recovered",
      );
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  },
);

test(
  "a platform that can't check namespaces never clears a lock that records them",
  { skip: process.platform === "win32" ? "Not on Windows" : false },
  async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-foreign-lock-"));
    const lock = path.join(directory, "write.lock");
    const pid = await deadPid();
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { value: "darwin" });
    try {
      for (const extra of ["pidns=1\nboot=x\n", "timens=1\n", "boot=x\n"]) {
        const contents = lockFor(pid, extra);
        fs.writeFileSync(lock, contents);
        assert.throws(
          () => withFileLock(lock, () => assert.fail("must not enter"), 30),
          /Pack is busy/,
          extra,
        );
        assert.equal(fs.readFileSync(lock, "utf8"), contents);
      }
      // One that names only this machine and a vanished PID is still cleared.
      fs.writeFileSync(lock, lockFor(pid, ""));
      assert.equal(
        withFileLock(lock, () => "recovered", 30),
        "recovered",
      );
    } finally {
      Object.defineProperty(process, "platform", platform);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  },
);

test("without hard links, the lock is created in place, complete, and still excludes", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-nolink-lock-"));
  const lock = path.join(directory, "write.lock");
  const link = fs.linkSync;
  try {
    for (const code of ["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EISDIR"]) {
      fs.linkSync = () => {
        throw Object.assign(new Error("no hard links"), { code });
      };
      assert.equal(
        withFileLock(lock, () => {
          const contents = fs.readFileSync(lock, "utf8");
          assert.match(contents, new RegExp(`^pid=${process.pid}$`, "m"));
          assert.match(contents, /^end=1$/m);
          // Held: another process (its link fails the same way) is refused and leaves it alone.
          const other = spawnSync(
            process.execPath,
            [
              "--input-type=module",
              "-e",
              `import fs from 'node:fs';
               import {withFileLock} from ${JSON.stringify(lockUrl)};
               fs.linkSync = () => { throw Object.assign(new Error('no'), {code: ${JSON.stringify(code)}}); };
               withFileLock(${JSON.stringify(lock)}, () => {}, 30);`,
            ],
            { encoding: "utf8" },
          );
          assert.match(other.stderr, /Pack is busy/);
          assert.equal(fs.readFileSync(lock, "utf8"), contents);
          return code;
        }),
        code,
      );
      assert.deepEqual(fs.readdirSync(directory), []);
    }
    // Other link errors are still errors.
    fs.linkSync = () => {
      throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
    };
    assert.throws(() => withFileLock(lock, () => assert.fail("must not enter")), /disk full/);
    assert.deepEqual(fs.readdirSync(directory), []);
  } finally {
    fs.linkSync = link;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("a lock left unfinished by a writer without hard links is not judged dead", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-partial-lock-"));
  const lock = path.join(directory, "write.lock");
  try {
    // Every prefix of a dead writer's lock short of its end line stays.
    const full = lockFor(await deadPid());
    for (let length = 0; length < full.length - 1; length += 7) {
      fs.writeFileSync(lock, full.slice(0, length));
      assert.throws(() => withFileLock(lock, () => assert.fail("must not enter"), 20), /busy/);
    }
    fs.writeFileSync(lock, full);
    // Windows soon gives the ID to another process, and can't tell the two apart.
    if (process.platform !== "win32")
      assert.equal(
        withFileLock(lock, () => "recovered", 20),
        "recovered",
      );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("releasing a lock removed by hand doesn't throw, and never removes another writer's", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-release-lock-"));
  const lock = path.join(directory, "write.lock");
  const warn = console.warn;
  const warned: string[] = [];
  console.warn = (message: string) => void warned.push(message);
  try {
    assert.equal(
      withFileLock(lock, () => {
        fs.unlinkSync(lock);
        return "result";
      }),
      "result",
    );
    assert.equal(warned.length, 1);
    // Removed and taken by someone else, whose lock stays.
    const theirs = lockFor(process.pid).replace("pid=", "lock=theirs\npid=");
    assert.equal(
      withFileLock(lock, () => {
        fs.writeFileSync(lock, theirs);
        return "result";
      }),
      "result",
    );
    assert.equal(fs.readFileSync(lock, "utf8"), theirs);
    // The transaction's own error survives too.
    assert.throws(
      () =>
        withFileLock(lock.replace("write", "other"), () => {
          fs.unlinkSync(lock.replace("write", "other"));
          throw new Error("transaction failed");
        }),
      /transaction failed/,
    );
  } finally {
    console.warn = warn;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("a lock that can't be removed doesn't mask the transaction's result or error", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-stuck-lock-"));
  const lock = path.join(directory, "write.lock");
  const rm = fs.rmSync;
  const error = console.error;
  const logged: unknown[][] = [];
  console.error = (...args: unknown[]) => void logged.push(args);
  try {
    fs.rmSync = ((file: fs.PathLike, ...args: [fs.RmOptions?]) => {
      if (String(file).endsWith(".lock"))
        throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
      return rm.call(fs, file, ...args);
    }) as typeof fs.rmSync;
    assert.equal(
      withFileLock(lock, () => "result"),
      "result",
    );
    assert.throws(
      () =>
        withFileLock(lock.replace("write", "other"), () => {
          throw new Error("transaction failed");
        }),
      /transaction failed/,
    );
    assert.equal(logged.length, 2);
  } finally {
    fs.rmSync = rm;
    console.error = error;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("a lock that keeps changing hands can't hold the main thread past twice the timeout", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-busy-lock-"));
  const lock = path.join(directory, "write.lock");
  const link = fs.linkSync;
  let turns = 0;
  try {
    // A new live writer takes the lock every 400 ms, always before the wait runs out.
    let changed = performance.now();
    fs.writeFileSync(lock, lockFor(process.pid));
    fs.linkSync = () => {
      if (performance.now() - changed > 400) {
        changed = performance.now();
        fs.writeFileSync(lock, lockFor(process.pid).replace("pid=", `lock=${turns++}\npid=`));
      }
      throw Object.assign(new Error("exists"), { code: "EEXIST" });
    };
    const started = performance.now();
    assert.throws(() => withFileLock(lock, () => assert.fail("must not enter"), 800), /busy/);
    const elapsed = performance.now() - started;
    assert.ok(elapsed >= 1_500, `waited ${elapsed} ms`);
    assert.ok(elapsed < 2_300, `waited ${elapsed} ms`);
  } finally {
    fs.linkSync = link;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("a waiter keeps waiting while the lock changes hands often, up to twice the timeout", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-contended-lock-"));
  const lock = path.join(directory, "write.lock");
  const link = fs.linkSync;
  let turns = 0;
  try {
    // Busy writers take turns every 20 ms, far more than three times before the first
    // timeout, and the pack is free only after it.
    const started = performance.now();
    let changed = started;
    fs.writeFileSync(lock, lockFor(process.pid));
    fs.linkSync = (from, to) => {
      if (performance.now() - started > 700) {
        fs.rmSync(lock, { force: true });
        return link(from, to);
      }
      if (performance.now() - changed > 20) {
        changed = performance.now();
        fs.writeFileSync(lock, lockFor(process.pid).replace("pid=", `lock=${turns++}\npid=`));
      }
      throw Object.assign(new Error("exists"), { code: "EEXIST" });
    };
    assert.equal(
      withFileLock(lock, () => "saved", 600),
      "saved",
    );
    assert.ok(turns > 3, `${turns} turns`);
    assert.ok(performance.now() - started >= 700);
  } finally {
    fs.linkSync = link;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("a lock released between attempts doesn't restart the wait", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-flicker-lock-"));
  const lock = path.join(directory, "write.lock");
  const link = fs.linkSync;
  try {
    // The holder is gone by the time anyone looks, every time.
    fs.linkSync = () => {
      fs.writeFileSync(lock, lockFor(process.pid));
      throw Object.assign(new Error("exists"), { code: "EEXIST" });
    };
    const read = fs.readFileSync;
    let flip = false;
    fs.readFileSync = ((file: fs.PathOrFileDescriptor, ...args: unknown[]) => {
      if (file === lock && (flip = !flip))
        throw Object.assign(new Error("gone"), { code: "ENOENT" });
      return (read as (...a: unknown[]) => unknown).call(fs, file, ...args);
    }) as typeof fs.readFileSync;
    try {
      const started = performance.now();
      assert.throws(() => withFileLock(lock, () => assert.fail("must not enter"), 800), /busy/);
      assert.ok(performance.now() - started < 1_500);
    } finally {
      fs.readFileSync = read;
    }
  } finally {
    fs.linkSync = link;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test(
  "after acquiring, temp files and guards left by dead writers are cleared; a live one's stay",
  { skip: process.platform === "win32" ? "Not on Windows" : false },
  async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-sweep-lock-"));
    const lock = path.join(directory, "write.lock");
    const dead = lockFor(await deadPid());
    const live = lockFor(process.pid);
    try {
      fs.writeFileSync(`${lock}.1-aaa.tmp`, dead);
      fs.writeFileSync(`${lock}.break-0123456789abcdef`, dead);
      fs.writeFileSync(`${lock}.2-bbb.tmp`, live);
      fs.writeFileSync(`${lock}.break-fedcba9876543210`, live);
      // Not ours to judge: an unfinished temp, another lock's, an unrelated file.
      fs.writeFileSync(`${lock}.3-ccc.tmp`, dead.replace("end=1\n", ""));
      fs.writeFileSync(path.join(directory, "other.lock.4-ddd.tmp"), dead);
      fs.writeFileSync(path.join(directory, "notes.txt"), "keep");
      assert.equal(
        withFileLock(lock, () => "done"),
        "done",
      );
      assert.deepEqual(fs.readdirSync(directory).sort(), [
        "notes.txt",
        "other.lock.4-ddd.tmp",
        "write.lock.2-bbb.tmp",
        "write.lock.3-ccc.tmp",
        "write.lock.break-fedcba9876543210",
      ]);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  },
);

test(
  "two waiters on a dead writer's lock take turns, and neither fails",
  { skip: process.platform === "win32" ? "Not on Windows" : false },
  async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-break-lock-"));
    const lock = path.join(directory, "write.lock");
    const log = path.join(directory, "log");
    const go = path.join(directory, "go");
    const pid = await deadPid();
    fs.writeFileSync(lock, lockFor(pid));
    // A guard left by a waiter that died while clearing the lock is cleared too.
    const guard = `${lock}.break-${createHash("sha256")
      .update(fs.readFileSync(lock, "utf8"))
      .digest("hex")
      .slice(0, 16)}`;
    fs.writeFileSync(guard, lockFor(await deadPid()));
    const waiter = (name: string) =>
      child(
        `
        import fs from 'node:fs';
        import {withFileLock} from ${JSON.stringify(lockUrl)};
        while (!fs.existsSync(${JSON.stringify(go)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
        withFileLock(${JSON.stringify(lock)}, () => {
          fs.appendFileSync(${JSON.stringify(log)}, '${name} in\\n');
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
          fs.appendFileSync(${JSON.stringify(log)}, '${name} out\\n');
        }, 1000);
      `,
        directory,
      );
    const waiters = [waiter("a"), waiter("b")];
    try {
      const done = waiters.map(succeeded);
      await delay(300);
      fs.writeFileSync(go, "go");
      await Promise.all(done);
      const lines = fs.readFileSync(log, "utf8").trim().split("\n");
      assert.equal(lines.length, 4);
      // One at a time: each "in" is followed by its own "out".
      assert.equal(lines[0]!.split(" ")[0], lines[1]!.split(" ")[0]);
      assert.equal(lines[2]!.split(" ")[0], lines[3]!.split(" ")[0]);
      assert.deepEqual(fs.readdirSync(directory).sort(), ["go", "log"]);
    } finally {
      for (const process of waiters) if (process.exitCode === null) process.kill();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  },
);

test("failed manifest rename removes its unique tempfile and releases its lock", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-write-failure-"));
  const previous = process.env.CATKIT_DATA_DIR;
  process.env.CATKIT_DATA_DIR = directory;
  const rename = fs.renameSync;
  try {
    const pack = createPack("original");
    fs.renameSync = () => {
      throw new Error("rename failed");
    };
    assert.throws(() => updatePack(pack.id, { name: "not saved" }), /rename failed/);
    fs.renameSync = rename;
    assert.equal(getPack(pack.id).name, "original");
    assert.deepEqual(fs.readdirSync(path.join(directory, "packs", pack.id)), ["pack.json"]);
    assert.deepEqual(fs.readdirSync(path.join(directory, "packs", ".locks")), []);
    assert.equal(updatePack(pack.id, { name: "retry" }).name, "retry");
  } finally {
    fs.renameSync = rename;
    if (previous === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

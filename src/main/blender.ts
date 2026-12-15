import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Also find Blender installed by the Windows installer, which does not set PATH. */
export function installedWindowsBlender(roots: string[]): string | undefined {
  for (const root of roots) {
    const directory = path.join(root, "Blender Foundation");
    if (!fs.existsSync(directory)) continue;
    const versions = fs
      .readdirSync(directory)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const version of versions) {
      const executable = path.join(directory, version, "blender.exe");
      if (fs.existsSync(executable)) return executable;
    }
  }
  return undefined;
}

const present = (file: string | undefined) => !!file && fs.existsSync(file);

/** `name` on PATH, as a full path. */
function onPath(name: string): string | undefined {
  return (process.env.PATH ?? "")
    .split(path.delimiter)
    .filter(Boolean)
    .map((folder) => path.join(folder, name))
    .find(present);
}

/** The newest of the folders named like `blender-4.5.1-linux-x64` that hold `executable`. */
function unpackedBlender(folders: string[], executable: string): string | undefined {
  return folders
    .filter(present)
    .flatMap((folder) =>
      fs
        .readdirSync(folder)
        .filter((name) => /^blender/i.test(name))
        .map((name) => path.join(folder, name, executable)),
    )
    .filter(present)
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];
}

const flatpakBlender = "org.blender.Blender";

/** Flatpak's Blender sees only the folders it is given, so it gets the ones jobs use. */
function flatpakCommand(): string[] | undefined {
  const flatpak = onPath("flatpak");
  const installed = [
    path.join("/var/lib/flatpak/app", flatpakBlender),
    path.join(os.homedir(), ".local/share/flatpak/app", flatpakBlender),
  ].some(present);
  if (!flatpak || !installed) return undefined;
  const folders = [os.tmpdir(), process.env.CATKIT_APP_ROOT, process.env.CATKIT_DATA_DIR];
  return [
    flatpak,
    "run",
    "--die-with-parent",
    "--share=network",
    "--filesystem=host",
    ...folders.flatMap((folder) => (folder ? [`--filesystem=${folder}`] : [])),
    "--command=blender",
    flatpakBlender,
  ];
}

/**
 * How to run Blender on this computer, or undefined without one: CATKIT_BLENDER, PATH,
 * then the places its installers, stores and unpacked downloads put it.
 */
export function findBlender(): string[] | undefined {
  if (process.env.CATKIT_BLENDER) return [process.env.CATKIT_BLENDER];
  const home = os.homedir();
  const steam = path.join("steamapps", "common", "Blender");
  const one = (file: string | undefined) => (file ? [file] : undefined);
  if (process.platform === "win32") {
    const roots = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"]].filter(
      (root): root is string => !!root,
    );
    return one(
      onPath("blender.exe") ??
        installedWindowsBlender(roots) ??
        roots.map((root) => path.join(root, "Steam", steam, "blender.exe")).find(present) ??
        unpackedBlender([home, path.join(home, "Downloads"), "C:\\"], "blender.exe"),
    );
  }
  if (process.platform === "darwin") {
    const app = "Blender.app/Contents/MacOS/Blender";
    return one(
      onPath("blender") ??
        [
          path.join("/Applications", app),
          path.join(home, "Applications", app),
          path.join(home, "Library/Application Support/Steam", steam, app),
        ].find(present),
    );
  }
  return (
    one(onPath("blender") ?? ["/snap/bin/blender"].find(present)) ??
    flatpakCommand() ??
    one(
      [
        path.join(home, ".steam/steam", steam, "blender"),
        path.join(home, ".local/share/Steam", steam, "blender"),
      ].find(present) ??
        unpackedBlender(
          [home, "/opt", path.join(home, "Applications"), path.join(home, "Downloads")],
          "blender",
        ),
    )
  );
}

/** The studio reports availability without launching Blender. Keep a bad override for job diagnostics. */
export function blenderAvailable(): boolean {
  if (process.env.CATKIT_BLENDER_PORT) return true;
  const executable = findBlender()?.[0];
  return (
    present(executable) ||
    (!!executable && path.basename(executable) === executable && !!onPath(executable))
  );
}

/** Blender's command line; a bare name when it wasn't found, so starting it reports that. */
export const blenderCommand = (): string[] => findBlender() ?? ["blender"];

/** One of CatKit's Blender scripts, which ship in the app's resources. */
export const blenderScript = (name: string) =>
  path.join(process.env.CATKIT_APP_ROOT ?? process.cwd(), "scripts", name);

/** Why Blender could not be started. */
export function blenderStartError(error: NodeJS.ErrnoException): Error {
  return new Error(
    error.code === "ENOENT"
      ? "Blender was not found. Install Blender or set CATKIT_BLENDER to its executable."
      : `Could not start Blender: ${error.message}`,
  );
}

/**
 * If the user's preferences enable the Blender MCP add-on, it starts its server on 9876 when
 * it registers. Stopping it before the window's event loop leaves the port to the Blender
 * CatKit works with, even when that one is down or restarting.
 */
const stopAddonServer =
  "import bpy; s = getattr(bpy.types, 'blendermcp_server', None); s and s.stop()";

/** Opens a Blender window to look at or edit models. It serves no port. */
export function openBlender(): Promise<void> {
  return spawnDetached(["--python-expr", stopAddonServer]);
}

/**
 * Runs in python3 before Blender: closes every descriptor Blender would inherit from
 * Electron (its DevTools socket, shared memory, the GPU) except the status pipe on fd
 * 3, then execs Blender. A failed exec writes its errno there; a successful one closes it.
 */
export const closeInheritedFds = `import os, sys
os.closerange(4, os.sysconf("SC_OPEN_MAX"))
os.set_inheritable(3, False)
try:
    os.execvp(sys.argv[1], sys.argv[1:])
except OSError as error:
    os.write(3, f"{error.errno} {error.strerror}".encode())
    sys.exit(127)`;

/** Starts Blender detached from CatKit, holding none of CatKit's descriptors. */
function spawnDetached(args: string[]): Promise<void> {
  const [blender, ...before] = blenderCommand() as [string, ...string[]];
  const direct = () => spawnBlender(blender, [...before, ...args]);
  // Windows hands a child only the handles it is given.
  if (process.platform === "win32") return direct();
  return new Promise<void>((resolve, reject) => {
    const child = spawn("python3", ["-c", closeInheritedFds, blender, ...before, ...args], {
      detached: true,
      stdio: ["ignore", "ignore", "ignore", "pipe"],
    });
    child.once("error", (error: NodeJS.ErrnoException) =>
      // Without python3, start Blender as before, inherited descriptors and all.
      error.code === "ENOENT" ? direct().then(resolve, reject) : reject(blenderStartError(error)),
    );
    child.once("spawn", () => {
      const status = child.stdio[3]!;
      let failure = "";
      status.on("data", (chunk: Buffer) => (failure += chunk.toString()));
      status.once("close", () => {
        child.unref();
        if (!failure) return resolve();
        const [errno, ...message] = failure.split(" ");
        const error: NodeJS.ErrnoException = new Error(message.join(" "));
        if (errno === "2") error.code = "ENOENT";
        reject(blenderStartError(error));
      });
    });
  });
}

function spawnBlender(command: string, args: string[]): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { detached: true, windowsHide: true, stdio: "ignore" });
    child.once("error", (error) => reject(blenderStartError(error)));
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

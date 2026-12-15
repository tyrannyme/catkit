import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { OperationInfo } from "../engine/protocol.ts";
import { CatkitError } from "../shared/errors.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
/** A checkout runs the sources; everyone else has the two bundles side by side. */
const fromSource = import.meta.url.endsWith(".ts");

export const commandProgram = path.join(here, fromSource ? "main.ts" : "catkit.mjs");
const engineProgram = fromSource
  ? path.join(here, "..", "engine", "index.ts")
  : path.join(here, "catkit-engine.mjs");

/** The folder with CatKit's scripts, skills, guide and fixtures: the nearest one above. */
function installRoot(): string {
  for (let folder = here; ; folder = path.dirname(folder)) {
    if (fs.existsSync(path.join(folder, "scripts", "blender_job.py"))) return folder;
    if (folder === path.dirname(folder))
      throw new CatkitError(
        "missing",
        `CatKit's scripts folder is missing next to ${here}.`,
        "Install CatKit again: the command needs the folders it came with.",
      );
  }
}

/** A checkout's command keeps to the checkout's data, as its app does, never the installed app's. */
export function keepToCheckout(): void {
  const { root } = install();
  if (fs.existsSync(path.join(root, "src", "cli", "main.ts")))
    process.env.CATKIT_USER_DATA ??= path.join(root, ".catkit-data");
}

/** When the engine's program was last changed: in a checkout, that is any file it runs. */
function builtAt(root: string): number {
  const files = fromSource
    ? ["agent", "src/engine", "src/main", "src/shared"].flatMap((folder) =>
        fs
          .readdirSync(path.join(root, folder), { recursive: true, encoding: "utf8" })
          .filter((name) => name.endsWith(".ts"))
          .map((name) => path.join(root, folder, name)),
      )
    : [engineProgram];
  return Math.round(Math.max(...files.map((file) => fs.statSync(file).mtimeMs)));
}

let found: { root: string; version: string; built: number } | undefined;
export function install() {
  if (!found) {
    const root = installRoot();
    const version =
      process.env.CATKIT_VERSION ??
      (JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { version: string })
        .version;
    const built = Number(process.env.CATKIT_BUILT) || builtAt(root);
    found = { root, version, built };
  }
  return found;
}

export const loadEngine = (): Promise<typeof import("../engine/index.ts")> =>
  // A computed address keeps the engine out of this bundle.
  import(/* @vite-ignore */ pathToFileURL(engineProgram).href);

/** Every operation, as described when the command was built, so help needs no engine. */
export async function loadOperations(): Promise<OperationInfo[]> {
  const file = path.join(here, "operations.json");
  if (!fromSource) return JSON.parse(fs.readFileSync(file, "utf8")) as OperationInfo[];
  return (await loadEngine()).describeOperations();
}

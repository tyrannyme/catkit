import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { CatkitError } from "../shared/errors.ts";
import { GODOT_VERSION, type GodotMeasurement, type GodotShared } from "../shared/pack-check.ts";
import { lowerPriority } from "./low-priority.ts";
import { temporaryFolder } from "./temporary.ts";

const godot = () => process.env.CATKIT_GODOT || "godot";
const script = () =>
  path.join(process.env.CATKIT_APP_ROOT ?? process.cwd(), "scripts", "godot_pack_check.gd");

function run(
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<{ code: number | null; stdout: string; log: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(godot(), args, {
      env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    lowerPriority(child);
    let stdout = "";
    let log = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      log = (log + chunk.toString()).slice(-16_000);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      log = (log + chunk.toString()).slice(-16_000);
    });
    const timeout = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timeout);
      reject(
        new CatkitError(
          "missing",
          error.code === "ENOENT"
            ? `Godot was not found. Install Godot ${GODOT_VERSION} or set CATKIT_GODOT to its executable.`
            : `Could not start Godot: ${error.message}`,
          "Only the check in Godot needs it; everything else works without.",
        ),
      );
    });
    child.on("close", (code, signal) => {
      clearTimeout(timeout);
      if (signal === "SIGKILL") reject(new Error("Godot timed out."));
      else resolve({ code, stdout, log });
    });
  });
}

/** Resolves with the exact version string, or rejects if it is not the pinned build. */
export async function godotVersion(): Promise<string> {
  const { stdout } = await run(["--version"], process.env, 30_000);
  return validateGodotVersion(stdout);
}

export function validateGodotVersion(stdout: string): string {
  const version = stdout.trim().split("\n").at(-1)?.trim() ?? "";
  if (version !== GODOT_VERSION)
    throw new CatkitError(
      "missing",
      `The pack check needs Godot ${GODOT_VERSION}, but ${godot()} reports ${version || "no version"}. Set CATKIT_GODOT to that build.`,
    );
  return version;
}

/**
 * Imports each GLB in a headless Godot with a throwaway project and user data,
 * so nothing is written to the user's Godot settings. Each `shared` pair plays the
 * clips of the piece `source` on the piece `id`.
 */
export async function measureInGodot(
  pieces: Array<{ id: string; file: string }>,
  timeoutMs = 300_000,
  shared: Array<{ id: string; source: string }> = [],
): Promise<{ version: string; measurements: GodotMeasurement[]; shared: GodotShared[] }> {
  const version = await godotVersion();
  const directory = temporaryFolder("godot");
  try {
    const project = path.join(directory, "project");
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(project, "project.godot"), "config_version=5\n");
    const input = path.join(directory, "input.json");
    const output = path.join(directory, "output.json");
    fs.writeFileSync(input, JSON.stringify({ pieces, shared }));
    const env = {
      ...process.env,
      XDG_CONFIG_HOME: path.join(directory, "config"),
      XDG_DATA_HOME: path.join(directory, "data"),
      XDG_CACHE_HOME: path.join(directory, "cache"),
      // Godot uses APPDATA on Windows rather than the XDG directories.
      APPDATA: path.join(directory, "config"),
      LOCALAPPDATA: path.join(directory, "data"),
    };
    const { code, log } = await run(
      ["--headless", "--path", project, "--script", script(), "--", input, output],
      env,
      timeoutMs,
    );
    if (code !== 0 || !fs.existsSync(output))
      throw new Error(`Godot could not run the pack check: ${log.slice(-2000)}`);
    const measured = JSON.parse(fs.readFileSync(output, "utf8")) as {
      pieces: GodotMeasurement[];
      shared: GodotShared[];
    };
    return { version, measurements: measured.pieces, shared: measured.shared };
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { glbClips } from "../shared/glb-clips.ts";
import { currentInvocation } from "../engine/context.ts";
import { requireWholeGlb } from "./glb-check.ts";
import { blenderCommand, blenderScript, blenderStartError } from "./blender.ts";
import { temporaryFolder } from "./temporary.ts";
import { writeWhole } from "./whole-file.ts";
import { lowerPriority } from "./low-priority.ts";

/** Textures Blender could not find, and the clips written to an FBX. */
export interface ConvertResult {
  missingTextures: string[];
  clips: string[];
  /** Maps of the model's materials that an FBX has no place for, such as "Iron: Metallic, Roughness". */
  leftOut: string[];
  /** The version of the Blender that converted it. */
  blender?: string;
  /** For a .vox input: how many voxels, the extent in voxels (x, y, z) and colours. */
  voxels?: { count: number; size: number[]; colors: number };
}

/**
 * Converts between GLB and FBX, or from a MagicaVoxel .vox, chosen by file
 * extensions, in a headless Blender process. It never touches the user's open
 * Blender session or the MCP bridge.
 */
export function convertModel(
  input: string,
  output: string,
  timeoutMs = 120_000,
): Promise<ConvertResult> {
  const [blender, ...before] = blenderCommand() as [string, ...string[]];
  const signal = currentInvocation()?.signal;
  return new Promise((resolve, reject) => {
    const child = spawn(
      blender,
      [
        ...before,
        "--background",
        "--factory-startup",
        "--python",
        blenderScript("blender_convert.py"),
        "--",
        input,
        output,
      ],
      {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        ...(signal && { signal, killSignal: "SIGKILL" }),
      },
    );
    lowerPriority(child);
    let log = "";
    const keep = (chunk: Buffer) => {
      log = (log + chunk.toString()).slice(-16_000);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timeout = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timeout);
      reject(blenderStartError(error));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timeout);
      const line = log.split("\n").findLast((item) => item.startsWith("CATKIT_RESULT "));
      const result = line
        ? (JSON.parse(line.slice("CATKIT_RESULT ".length)) as {
            ok: boolean;
            error?: string;
            missingTextures?: string[];
            clips?: string[];
            leftOut?: string[];
            blender?: string;
            voxels?: ConvertResult["voxels"];
          })
        : null;
      if (result?.ok && code === 0 && fs.existsSync(output))
        resolve({
          missingTextures: result.missingTextures ?? [],
          clips: result.clips ?? [],
          leftOut: result.leftOut ?? [],
          ...(result.blender && { blender: result.blender }),
          ...(result.voxels && { voxels: result.voxels }),
        });
      else if (signal === "SIGKILL") reject(new Error("Blender model conversion timed out."));
      else
        reject(
          new Error(
            `Blender could not convert ${path.basename(input)}: ${result?.error ?? log.slice(-2000)}`,
          ),
        );
    });
  });
}

/**
 * Writes the converted file atomically, so concurrent callers never see a partial
 * model. Blender opens an FBX again and fails the conversion if its textures, meshes,
 * names, size or clips differ from the model's. One made from a GLB must keep every clip.
 * A file that is there by the end stays, unless `overwrite` says to replace it.
 */
export async function convertModelFile(
  input: string,
  output: string,
  overwrite = false,
): Promise<ConvertResult> {
  if (/\.glb$/i.test(input)) requireWholeGlb(fs.readFileSync(input), path.basename(input));
  const directory = temporaryFolder("convert");
  try {
    // An FBX names the folder of its textures after itself.
    const temporary = path.join(directory, path.basename(output));
    const convert = () => convertModel(input, temporary);
    const result = await (currentInvocation()?.blenderTurn(
      `${path.basename(input)} conversion`,
      convert,
    ) ?? convert());
    if (/\.glb$/i.test(input) && /\.fbx$/i.test(output)) {
      const lost = glbClips(fs.readFileSync(input))
        .map((clip) => clip.name)
        .filter((name) => !result.clips.includes(name));
      if (lost.length)
        throw new Error(
          `The FBX would lose the ${lost.join(", ")} ${lost.length === 1 ? "clip" : "clips"}. Only clips that move jointed parts through one rig convert to FBX.`,
        );
    }
    writeWhole(output, fs.readFileSync(temporary), { overwrite });
    return result;
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

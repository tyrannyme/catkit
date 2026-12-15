import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { promisify } from "node:util";
import { fbxCopyPath, fbxRecordPath } from "../shared/store-pack.ts";
import { blenderCommand, blenderScript } from "./blender.ts";

/** What an FBX copy was made from and with, and the copy itself, each as a hash or a version. */
interface FbxRecord {
  glb: string;
  converter: string;
  blender: string;
  fbx: string;
}

const sha = (bytes: Uint8Array) => crypto.createHash("sha256").update(bytes).digest("hex");
/** Everything that decides what an FBX holds besides its GLB and Blender. */
const converterScripts = [
  "blender_convert.py",
  "blender_outside.py",
  "blender_clips.py",
  "blender_voxels.py",
];
const converter = () =>
  sha(Buffer.concat(converterScripts.map((name) => fs.readFileSync(blenderScript(name)))));

const versions = new Map<string, Promise<string | undefined>>();
/** The version of the Blender that converts, asked once; undefined when there is none. */
function blenderVersion(): Promise<string | undefined> {
  const command = blenderCommand();
  const key = command.join("\0");
  const [program, ...before] = command as [string, ...string[]];
  let version = versions.get(key);
  if (!version) {
    version = promisify(execFile)(program, [...before, "--version"], {
      timeout: 60_000,
      windowsHide: true,
    }).then(
      ({ stdout }) => /^Blender (.+)$/m.exec(stdout)?.[1]?.trim(),
      () => {
        versions.delete(key);
        return undefined;
      },
    );
    versions.set(key, version);
  }
  return version;
}

/** The record to keep beside an FBX made just now, by the Blender that says it is `blender`. */
export function fbxRecord(glb: Uint8Array, fbx: Uint8Array, blender = ""): Buffer {
  versions.set(blenderCommand().join("\0"), Promise.resolve(blender));
  const record: FbxRecord = { glb: sha(glb), converter: converter(), blender, fbx: sha(fbx) };
  return Buffer.from(`${JSON.stringify(record, null, 2)}\n`);
}

/**
 * Whether a GLB's FBX copy is what converting it now would give: from the same GLB, by the same
 * scripts and the same Blender, and whole. Without a Blender there is nothing to make another
 * with, so any copy these scripts made will do.
 */
export async function hasCurrentFbx(glbFile: string): Promise<boolean> {
  try {
    const record = JSON.parse(
      await fs.promises.readFile(fbxRecordPath(glbFile), "utf8"),
    ) as FbxRecord;
    if (record.converter !== converter()) return false;
    if (record.blender !== ((await blenderVersion()) ?? record.blender)) return false;
    return (
      record.glb === sha(await fs.promises.readFile(glbFile)) &&
      record.fbx === sha(await fs.promises.readFile(fbxCopyPath(glbFile)))
    );
  } catch {
    return false;
  }
}

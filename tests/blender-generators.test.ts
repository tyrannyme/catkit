import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const blender = process.env.CATKIT_TEST_BLENDER ?? "blender";
const blenderAvailable = spawnSync(blender, ["--version"], { timeout: 10_000 }).status === 0;
const addonParent =
  process.env.CATKIT_BLENDER_ADDONS_DIR ??
  path.join(
    process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share"),
    "CatKit",
    "blender-addons",
  );
const addonRoot = path.join(addonParent, "extra_mesh_objects-0.4.1");
const manifest = path.join(addonRoot, "blender_manifest.toml");
const addonAvailable =
  fs.existsSync(manifest) &&
  /id\s*=\s*"extra_mesh_objects"/.test(fs.readFileSync(manifest, "utf8")) &&
  /version\s*=\s*"0\.4\.1"/.test(fs.readFileSync(manifest, "utf8")) &&
  [
    "add_mesh_gears.py",
    "add_mesh_beam_builder.py",
    "add_mesh_round_cube.py",
    "add_mesh_gemstones.py",
  ].every((name) => fs.existsSync(path.join(addonRoot, name)));

test(
  "Extra Mesh generators export scoped, nondegenerate Blender geometry",
  {
    skip: !blenderAvailable
      ? "Blender executable unavailable; set CATKIT_TEST_BLENDER."
      : !addonAvailable
        ? `Extra Mesh Objects 0.4.1 unavailable at ${addonRoot}; run python scripts/install_blender_extra_mesh.py --target ${addonParent}.`
        : false,
    timeout: 90_000,
  },
  () => {
    const result = spawnSync(
      blender,
      [
        "--background",
        "--factory-startup",
        "--python-exit-code",
        "1",
        "--python",
        fileURLToPath(new URL("./blender_generators_test.py", import.meta.url)),
      ],
      { encoding: "utf8", timeout: 80_000, maxBuffer: 2 * 1024 * 1024 },
    );
    assert.equal(result.status, 0, result.error?.message ?? `${result.stdout}\n${result.stderr}`);
  },
);

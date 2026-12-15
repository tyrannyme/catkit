import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  blenderJobScripts,
  buildBlenderJobScript,
  modulesNamedBy,
} from "../agent/lib/blender-job.ts";

const blender = process.env.CATKIT_TEST_BLENDER ?? "blender";

test("job helper modules never redefine each other's top-level names", () => {
  // The modules are concatenated into one Python namespace, so a later
  // definition silently replaces an earlier one with the same name.
  const owners = new Map<string, string>();
  for (const name of blenderJobScripts) {
    const source = fs.readFileSync(new URL(`../scripts/${name}`, import.meta.url), "utf8");
    for (const match of source.matchAll(/^(?:def|class) (\w+)|^(\w+)\s*=(?!=)/gm)) {
      const symbol = match[1] ?? match[2]!;
      const owner = owners.get(symbol);
      assert.ok(!owner || owner === name, `${symbol} is defined in both ${owner} and ${name}`);
      owners.set(symbol, name);
    }
  }
});

const available = spawnSync(blender, ["--version"], { timeout: 10_000 }).status === 0;

test(
  "Blender jobs preserve user data through creation, refinement, texture export and failure",
  {
    skip: available ? false : "Blender executable unavailable; set CATKIT_TEST_BLENDER.",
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
        fileURLToPath(new URL("./blender_job_test.py", import.meta.url)),
      ],
      { encoding: "utf8", timeout: 80_000, maxBuffer: 2 * 1024 * 1024 },
    );
    assert.equal(result.status, 0, result.error?.message ?? `${result.stdout}\n${result.stderr}`);
  },
);

test(
  "Palette UV channels and materials survive mixed geometry and native refinement",
  {
    skip: available ? false : "Blender executable unavailable; set CATKIT_TEST_BLENDER.",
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
        fileURLToPath(new URL("./blender_palette_test.py", import.meta.url)),
      ],
      { encoding: "utf8", timeout: 80_000, maxBuffer: 2 * 1024 * 1024 },
    );
    assert.equal(result.status, 0, result.error?.message ?? `${result.stdout}\n${result.stderr}`);
  },
);

test(
  "Contact hotspots put piercings before joints and keep cameras outside",
  {
    skip: available ? false : "Blender executable unavailable; set CATKIT_TEST_BLENDER.",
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
        fileURLToPath(new URL("./blender_construction_test.py", import.meta.url)),
      ],
      { encoding: "utf8", timeout: 80_000, maxBuffer: 2 * 1024 * 1024 },
    );
    assert.equal(result.status, 0, result.error?.message ?? `${result.stdout}\n${result.stderr}`);
  },
);

test(
  "Bone chains added to an imported rig weight only the vertices near them",
  {
    skip: available ? false : "Blender executable unavailable; set CATKIT_TEST_BLENDER.",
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
        fileURLToPath(new URL("./blender_bone_chain_test.py", import.meta.url)),
      ],
      { encoding: "utf8", timeout: 80_000, maxBuffer: 2 * 1024 * 1024 },
    );
    assert.equal(result.status, 0, result.error?.message ?? `${result.stdout}\n${result.stderr}`);
  },
);

test(
  "The imported-rig skill's run, idle and tail keep a Mixamo rig's feet on the ground",
  {
    skip: available ? false : "Blender executable unavailable; set CATKIT_TEST_BLENDER.",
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
        fileURLToPath(new URL("./blender_rig_clips_test.py", import.meta.url)),
      ],
      { encoding: "utf8", timeout: 80_000, maxBuffer: 2 * 1024 * 1024 },
    );
    assert.equal(result.status, 0, result.error?.message ?? `${result.stdout}\n${result.stderr}`);
  },
);

test(
  "Jointed models export walk, hit and die clips and keep them through refinement",
  {
    skip: available ? false : "Blender executable unavailable; set CATKIT_TEST_BLENDER.",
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
        fileURLToPath(new URL("./blender_clips_test.py", import.meta.url)),
      ],
      { encoding: "utf8", timeout: 80_000, maxBuffer: 2 * 1024 * 1024 },
    );
    assert.equal(result.status, 0, result.error?.message ?? `${result.stdout}\n${result.stderr}`);
  },
);

test(
  "A job's helpers have readable source, and its errors still name the agent's script lines",
  {
    skip: available ? false : "Blender executable unavailable; set CATKIT_TEST_BLENDER.",
    timeout: 90_000,
  },
  () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-job-source-"));
    const run = (code: string) => {
      const script = path.join(work, "job.py");
      const config = { work, report: path.join(work, "report.json"), code, references: {} };
      fs.writeFileSync(script, buildBlenderJobScript(config));
      return spawnSync(
        blender,
        ["--background", "--factory-startup", "--python-exit-code", "1", "--python", script],
        { encoding: "utf8", timeout: 80_000, maxBuffer: 4 * 1024 * 1024 },
      );
    };
    try {
      const read = run(
        "import inspect\nprint(inspect.getsource(catkit_card_strip).splitlines()[0])\nprint(inspect.getsourcefile(catkit_card_strip))\nbpy.ops.mesh.primitive_cube_add()\n",
      );
      assert.equal(read.status, 0, `${read.stdout}\n${read.stderr}`);
      const report = JSON.parse(fs.readFileSync(path.join(work, "report.json"), "utf8"));
      assert.match(report.printed, /^def catkit_card_strip\(/);
      assert.match(report.printed, /scripts[\\/]blender_cards\.py\n$/);
      // An error raised inside a helper names the agent's line, and the traceback the helper's.
      const failed = run(
        "bpy.ops.mesh.primitive_cube_add()\ncatkit_card_strip('Ivy', None, [(0, 0, 0)], 0.2)\n",
      );
      assert.notEqual(failed.status, 0);
      const output = `${failed.stdout}\n${failed.stderr}`;
      assert.match(
        output,
        /ValueError: A strip needs at least two different points\. \(at CatKit asset code line 2: catkit_card_strip/,
      );
      assert.match(
        output,
        /blender_cards\.py", line \d+, in catkit_card_strip\r?\n\s+raise ValueError/,
      );
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  },
);

test("a job carries only the pack modules its code reaches", () => {
  const modules = {
    village_kit: "PALETTE = 1\n",
    vk_trees: "from village_kit import PALETTE\n",
    vk_rocks: "import village_kit\n",
    pm_unused: "raise RuntimeError()\n",
  };
  assert.deepEqual(
    Object.keys(modulesNamedBy("import vk_trees\nvk_trees.build()", modules)).sort(),
    ["village_kit", "vk_trees"],
  );
  assert.deepEqual(modulesNamedBy("print('no modules')", modules), {});
});

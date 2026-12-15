import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { copyResources } from "../forge/resources.ts";
import { sampleFixtures } from "../src/shared/pack.ts";

test("a package holds what CatKit reads and no trace of the checkout", async (context) => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-resources-"));
  context.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const root = path.join(temporary, "check out");
  const resources = path.join(temporary, "resources");
  for (const folder of ["assets", "fixtures", "scripts"])
    fs.cpSync(folder, path.join(root, folder), {
      recursive: true,
      filter: (file) => !file.includes("reference-library/"),
    });
  for (const file of [
    "LICENSE",
    "THIRD_PARTY_NOTICES.md",
    "agent/skills",
    "bin",
    "guide",
    "src/renderer/assets",
  ])
    fs.cpSync(file, path.join(root, file), { recursive: true });
  const agent = path.join(root, "agent", "agent.ts");
  const server = path.join(".output", "server", "index.mjs");
  fs.mkdirSync(path.join(root, path.dirname(server)), { recursive: true });
  const manifest = JSON.stringify({ path: agent, name: "Café" });
  fs.writeFileSync(
    path.join(root, server),
    [agent, manifest, JSON.stringify(manifest), agent.replaceAll("\\", "/")].join("\n"),
  );

  fs.mkdirSync(path.join(root, "cli"));
  fs.writeFileSync(path.join(root, "cli", "any-file.mjs"), "");

  await copyResources(root, resources);

  // The command, with whatever its build made, and what it reads.
  for (const file of ["bin/catkit.mjs", "cli/any-file.mjs", "guide/start.md", "agent/skills"])
    assert.ok(fs.existsSync(path.join(resources, file)), file);

  for (const file of [
    "src/renderer/assets/fonts/LICENSE.md",
    "src/renderer/assets/oidn/LICENSE.txt",
    "src/renderer/assets/spectrum-icons/LICENSE",
    "scripts/install_blender_extra_mesh.py",
  ])
    assert.deepEqual(fs.readFileSync(path.join(resources, file)), fs.readFileSync(file));

  for (const { file } of sampleFixtures)
    assert.ok(fs.existsSync(path.join(resources, "fixtures", file)), file);
  const scripts = fs.readdirSync(path.join(resources, "scripts"));
  assert.deepEqual(
    scripts.filter((name) => !/\.(py|gd)$/.test(name)),
    [],
  );
  // Scripts named in the app's source, which read them from the package.
  for (const folder of ["src/main", "agent/lib", "agent/tools"])
    for (const name of fs.readdirSync(folder))
      if (/(?<!\.test)\.ts$/.test(name))
        for (const [script] of fs
          .readFileSync(path.join(folder, name), "utf8")
          .matchAll(/\b(?:blender|godot)_\w+\.(?:py|gd)\b/g))
          assert.ok(scripts.includes(script), `${script}, named in ${folder}/${name}`);
  assert.deepEqual(
    fs.readdirSync(resources, { recursive: true }).filter((name) => /__pycache__/.test(`${name}`)),
    [],
  );

  const built = fs.readFileSync(path.join(resources, server), "utf8");
  assert.ok(!built.includes("check out"), built);
  assert.ok(built.includes("Café"));
});

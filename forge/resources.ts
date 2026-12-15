import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

/** The files the installed app reads, and the licences. The rest serve tests, evals and CatKit's own development. */
const shipped = [
  "LICENSE",
  "THIRD_PARTY_NOTICES.md",
  // The `catkit` command, all that `pnpm build:cli` made, and what it reads.
  "agent/skills",
  "bin",
  "cli",
  "guide",
  "assets/icon.png",
  "fixtures/LICENSE.txt",
  "fixtures/cart.glb",
  "fixtures/lantern.glb",
  "fixtures/reference-library.lock.json",
  "fixtures/rock-large.glb",
  "fixtures/studies",
  "fixtures/tree.glb",
  "scripts/godot_pack_check.gd",
  "scripts/godot_effects.gd",
  "scripts/install_blender_extra_mesh.py",
  "scripts/reference_library.py",
  // THIRD_PARTY_NOTICES.md points at these.
  "src/renderer/assets/fonts/LICENSE.md",
  "src/renderer/assets/oidn/LICENSE.txt",
  "src/renderer/assets/spectrum-icons/LICENSE",
];

/** Copies what CatKit reads from disk, beside app.asar: Blender, Godot and the agent can't read inside it. */
export async function copyResources(root: string, resources: string): Promise<void> {
  const blenderScripts = (await readdir(path.join(root, "scripts")))
    .filter((name) => /^blender_\w+\.py$/.test(name))
    .map((name) => `scripts/${name}`);
  for (const file of [...shipped, ...blenderScripts])
    await cp(path.join(root, file), path.join(resources, file), { recursive: true });
  await copyAgent(root, resources);
}

/** Copies the built agent. Eve writes the checkout's absolute path into it; a package says /catkit instead. */
async function copyAgent(root: string, resources: string): Promise<void> {
  // With forward slashes, and with a Windows path's backslashes as JSON escapes them, up to twice over.
  const spellings = (folder: string) =>
    ["/", "\\", "\\\\", "\\\\\\\\"].map((separator) =>
      bytes(folder.replaceAll(path.sep, separator)),
    );
  const checkout = spellings(root);
  const neutral = spellings(path.join(path.parse(root).root, "catkit"));
  const source = path.join(root, ".output");
  for (const entry of await readdir(source, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const from = path.join(entry.parentPath, entry.name);
    const to = path.join(resources, ".output", path.relative(source, from));
    let contents = await readFile(from, "latin1");
    checkout.forEach((spelling, index) => {
      contents = contents.replaceAll(spelling, neutral[index]!);
    });
    await mkdir(path.dirname(to), { recursive: true });
    await writeFile(to, contents, "latin1");
  }
}

/** Text as the latin1 string of its UTF-8 bytes. latin1 carries any file's bytes through a string unchanged. */
const bytes = (text: string) => Buffer.from(text).toString("latin1");

/** CatKit's interface is English only, so Chromium's other 54 languages go. */
export async function keepEnglishLocale(electron: string): Promise<void> {
  const locales = path.join(electron, "locales");
  for (const name of await readdir(locales))
    if (name !== "en-US.pak") await rm(path.join(locales, name));
}

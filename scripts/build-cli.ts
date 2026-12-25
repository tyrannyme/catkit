/**
 * Bundles the `catkit` command into cli/, where it needs only Node. The engine is a
 * bundle of its own, so a command or an MCP client that merely calls one starts fast
 * and stays small. `operations.json` describes every operation, for help and tool lists,
 * and `page/` draws scenes, clips and turnarounds in a browser without a window.
 */
import fs from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const outDir = path.join(root, "cli");
const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as {
  version: string;
};

fs.rmSync(outDir, { recursive: true, force: true });
for (const [name, entry] of [
  ["catkit", "src/cli/main.ts"],
  ["catkit-engine", "src/engine/index.ts"],
] as const)
  await build({
    root,
    configFile: false,
    logLevel: "warn",
    publicDir: false,
    define: {
      "process.env.CATKIT_VERSION": JSON.stringify(version),
      // Archives don't keep a file's own date, and a later build replaces an older engine.
      "process.env.CATKIT_BUILT": JSON.stringify(String(Date.now())),
    },
    ssr: { noExternal: true },
    build: {
      ssr: entry,
      outDir,
      emptyOutDir: false,
      minify: true,
      target: "node24",
      rolldownOptions: {
        external: builtinModules.flatMap((module) => [module, `node:${module}`]),
        output: {
          entryFileNames: `${name}.mjs`,
          chunkFileNames: `${name}-[name].mjs`,
        },
      },
    },
  });

await build({
  root,
  configFile: path.join(root, "vite.headless.config.mts"),
  logLevel: "error",
  build: { outDir: path.join(outDir, "page") },
});

// Both the standalone command and the desktop resources include cli/.
for (const file of [
  "eve/LICENSE",
  "eve/NOTICE",
  "gltf-validator/LICENSE",
  "gltf-validator/NOTICES",
])
  fs.cpSync(path.join(root, "node_modules", file), path.join(outDir, "licenses", file));

const { describeOperations } = await import("../src/engine/index.ts");
const operations = describeOperations();
fs.writeFileSync(path.join(outDir, "operations.json"), JSON.stringify(operations));
const { relayFacts } = await import("../src/cli/relay.ts");
fs.writeFileSync(path.join(outDir, "mcp.json"), JSON.stringify(relayFacts(operations)));
// The small MCP relays, for the systems whose relay was built. Artifacts don't keep what may be run.
const relays = path.join(root, "relay", "bin");
for (const file of fs.existsSync(relays) ? fs.readdirSync(relays) : []) {
  fs.copyFileSync(path.join(relays, file), path.join(outDir, file));
  fs.chmodSync(path.join(outDir, file), 0o755);
}
const size = (file: string): number =>
  fs.statSync(file).isDirectory()
    ? fs.readdirSync(file).reduce((sum, name) => sum + size(path.join(file, name)), 0)
    : fs.statSync(file).size;
for (const file of fs.readdirSync(outDir))
  console.log(`cli/${file}`, `${Math.ceil(size(path.join(outDir, file)) / 1024)} KB`);

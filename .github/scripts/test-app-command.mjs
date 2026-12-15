// Uses an installed CatKit as the `catkit` command, as docs/cli.md says to, and through the entry
// `catkit setup` writes for MCP clients. The argument is the AppImage, or Windows' catkit.cmd.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const program = path.resolve(process.argv[2]);
const folder = fs.mkdtempSync(path.join(os.tmpdir(), "cat kit "));
const env = { ...process.env, CATKIT_USER_DATA: path.join(folder, "user data") };

// Windows runs a .cmd file only through its shell, which needs the quotes.
const shell = program.endsWith(".cmd");
const catkit = (...words) =>
  execFileSync(shell ? `"${program}"` : program, words, {
    cwd: folder,
    env,
    shell,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });

/** Its exit code is 1 when something is missing. */
function doctor() {
  try {
    return JSON.parse(catkit("doctor"));
  } catch (error) {
    return JSON.parse(error.stdout);
  }
}

try {
  assert.match(catkit("--help"), /Start here: catkit guide/);
  const { checks } = doctor();
  console.log(checks);
  // Building models has tests of its own; a package starts without Blender.
  const missing = checks.filter(({ name, ok }) => !ok && name !== "Blender");
  assert.deepEqual(missing, [], "doctor finds everything else");

  catkit("setup", "claude", "--write");
  const { mcpServers } = JSON.parse(fs.readFileSync(path.join(folder, ".mcp.json"), "utf8"));
  console.log(mcpServers.catkit);
  const client = new Client({ name: "packages", version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({
      ...mcpServers.catkit,
      env: { ...env, ...mcpServers.catkit.env },
      cwd: folder,
    }),
  );
  const { tools } = await client.listTools();
  console.log(`${tools.length} tools over MCP`);
  const created = await client.callTool({ name: "create_pack", arguments: { name: "Market" } });
  assert(!created.isError, JSON.stringify(created));
  await client.close();

  // The same library, and the engine that the MCP entry started.
  const captured = JSON.parse(catkit("scene", "capture", "--pack", "Market"));
  console.log(captured.images, captured.next ?? "");
  assert(fs.statSync(captured.images[0]).size > 0, "a scene is drawn");

  // Backups run on a thread that starts from the packaged program.
  catkit("pack", "backup", "market.zip", "--pack", "Market");
  assert.equal(JSON.parse(catkit("pack", "restore", "market.zip")).name, "Market");
} finally {
  catkit("stop", "--force");
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

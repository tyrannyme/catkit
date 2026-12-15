import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { shell } from "../../tests/shell.ts";

// .github/scripts/test-setup.mjs does this with real installs, updates and Nodes.
const root = fileURLToPath(new URL("../..", import.meta.url)).replace(/[\\/]$/, "");
const windows = process.platform === "win32";

/** A `catkit` in a folder for PATH, as package managers make it; without a program, another tool's. */
function putCatkit(folder: string, program?: string): string {
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, windows ? "catkit.cmd" : "catkit");
  const run = `"${process.execPath}" "${program}"`;
  const lines = windows
    ? ["@echo off", program ? `${run} %*` : "echo 1.0"]
    : ["#!/bin/sh", program ? `exec ${run} "$@"` : "echo 1.0"];
  fs.writeFileSync(file, lines.join(windows ? "\r\n" : "\n"), { mode: 0o755 });
  return file;
}

test("a saved entry is the catkit on PATH that leads to this install, and it starts", async (t) => {
  const { folder, start } = shell(t);
  const other = path.dirname(putCatkit(path.join(folder, "other tool")));
  const program = path.join(root, "src", "cli", "main.ts");
  // pnpm dlx puts its own first, and removes it later.
  const passing = path.dirname(putCatkit(path.join(folder, "dlx", "bin"), program));
  const launcher = putCatkit(path.join(folder, "my tools"), program);
  const PATH = [other, passing, path.dirname(launcher), process.env.PATH].join(path.delimiter);
  const setup = async (...args: string[]) => {
    const { code, out, err, json } = await start(["setup", ...args], { PATH }).ended;
    assert.equal(code, 0, out + err);
    return json();
  };
  const library = path.join(folder, "my packs");
  assert.equal((await setup("cursor", "--write", "--library", library)).note, undefined);
  const file = path.join(folder, ".cursor", "mcp.json");
  const { catkit } = JSON.parse(fs.readFileSync(file, "utf8")).mcpServers;
  const expected = windows
    ? { command: "cmd", args: ["/d", "/c", "call", launcher] }
    : { command: launcher, args: [] };
  assert.deepEqual(catkit, {
    command: expected.command,
    args: [...expected.args, "mcp", "--library", library],
  });
  const { add } = await setup("codex");
  assert.ok(add.includes(`command = ${JSON.stringify(expected.command)}\n`), add);
  assert.ok(add.includes(`args = ${JSON.stringify([...expected.args, "mcp"])}\n`), add);
  // Typed into a shell, its space stays inside the word.
  const quote = windows ? `"` : "'";
  assert.ok((await setup("claude")).run.endsWith(`${quote}${launcher}${quote} mcp`));

  const client = new Client({ name: "saved entry", version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({
      ...catkit,
      cwd: folder,
      env: { ...getDefaultEnvironment(), CATKIT_USER_DATA: path.join(folder, "user data") },
    }),
  );
  assert.equal(client.getServerVersion()!.name, "catkit");
  await client.close();
});

test("without one on PATH the entry names this copy, and says what that means", async (t) => {
  const { folder, start } = shell(t);
  const { json } = await start(["setup", "claude", "--write"], {
    PATH: path.dirname(process.execPath),
  }).ended;
  assert.match(json().note, /Run setup again if either moves/);
  const { catkit } = JSON.parse(fs.readFileSync(path.join(folder, ".mcp.json"), "utf8")).mcpServers;
  assert.deepEqual(catkit, {
    command: process.execPath,
    args: [path.join(root, "bin", "catkit.mjs"), "mcp"],
  });
});

test(
  "fnm's link for one shell isn't saved, but the folder it leads to",
  { skip: windows && "Not on Windows: links need a permission there" },
  async (t) => {
    const { folder, start } = shell(t);
    const launcher = putCatkit(
      path.join(folder, "node-versions", "bin"),
      path.join(root, "src", "cli", "main.ts"),
    );
    fs.mkdirSync(path.join(folder, "fnm_multishells"));
    const link = path.join(folder, "fnm_multishells", "123");
    fs.symlinkSync(path.dirname(launcher), link);
    const { json } = await start(["setup", "claude"], { PATH: `${link}:${process.env.PATH}` })
      .ended;
    assert.equal(json().add.mcpServers.catkit.command, fs.realpathSync(launcher));
  },
);

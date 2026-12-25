// Whether the entries `catkit setup` writes outlive an update: node test-setup.mjs, after `pnpm build:cli`
//
// Installs the command globally with pnpm and npm, saves the entries for Claude Code, Cursor and
// Codex, then updates the command, moves Node, and starts each entry as it was saved. Nobody can
// correct an entry later: it is in people's own files. Also runs the commands docs/cli.md has for
// PowerShell, in each PowerShell there is.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";

const windows = process.platform === "win32";
// The spaces are part of the test.
const folder = fs.mkdtempSync(path.join(os.tmpdir(), "cat kit "));
const home = path.join(folder, "home");
fs.mkdirSync(home);

shell("npm", ["pack", "--silent", "--pack-destination", folder]);
const [packed] = fs.readdirSync(folder).filter((name) => name.endsWith(".tgz"));
execFileSync("tar", ["xzf", packed], { cwd: folder });
const unpacked = path.join(folder, "package");

/** The package as release.yml publishes it, under a version of its own. */
function packageOf(version) {
  const source = path.join(folder, `source ${version}`);
  fs.cpSync(unpacked, source, { recursive: true });
  const file = path.join(source, "package.json");
  const about = JSON.parse(fs.readFileSync(file, "utf8"));
  delete about.dependencies;
  delete about.devDependencies;
  fs.writeFileSync(file, JSON.stringify({ ...about, version }));
  // The build writes the version into the program, whichever file that part ends up in.
  const programs = fs.readdirSync(path.join(source, "cli")).filter((name) => name.endsWith(".mjs"));
  const stamped = programs.filter((name) => {
    const program = path.join(source, "cli", name);
    const built = fs.readFileSync(program, "utf8");
    const changed = built.replace(/version:(["'`])[^"'`]+\1,built:/, `version:"${version}",built:`);
    fs.writeFileSync(program, changed);
    return changed !== built;
  });
  assert.equal(stamped.length, 1, "one part of the program has its version");
  const facts = path.join(source, "cli", "mcp.json");
  const said = JSON.parse(fs.readFileSync(facts, "utf8"));
  said.version = said.server.serverInfo.version = version;
  fs.writeFileSync(facts, JSON.stringify(said));
  shell("npm", ["pack", "--silent", "--pack-destination", folder], { cwd: source });
  return path.join(folder, `catkit-${version}.tgz`);
}

/** Windows starts npm, pnpm and catkit, which are .cmd files, only through its shell. */
function shell(program, words, options = {}) {
  const quoted = (word) => (/\s/.test(word) ? `"${word}"` : word);
  return execFileSync(windows ? quoted(program) : program, windows ? words.map(quoted) : words, {
    shell: windows,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    ...options,
  });
}

/** Node in a folder of its own, as version managers keep it. */
function nodeIn(name) {
  const at = path.join(folder, name);
  fs.mkdirSync(at);
  const program = path.join(at, windows ? "node.exe" : "node");
  fs.copyFileSync(process.execPath, program);
  // The installed command has to run by this one, or moving it would show nothing.
  const [found] = shell(windows ? "where" : "which", ["node"], {
    env: { ...process.env, PATH: [at, process.env.PATH].join(path.delimiter) },
  }).split(/\r?\n/);
  assert.equal(found, program);
  return at;
}

const [first, second] = ["1.0.0", "1.1.0"].map(packageOf);
const managers = {
  pnpm: {
    bin: (prefix) => path.join(prefix, "bin"),
    install: (file) => ["pnpm", ["add", "--global", `catkit@file:${file}`]],
  },
  npm: {
    bin: (prefix) => (windows ? prefix : path.join(prefix, "bin")),
    install: (file, prefix) => ["npm", ["install", "--global", "--prefix", prefix, file]],
  },
};

async function survives(name) {
  const { bin, install } = managers[name];
  const prefix = path.join(folder, `${name} home`);
  const project = path.join(folder, `${name} project`);
  for (const made of [bin(prefix), project]) fs.mkdirSync(made, { recursive: true });
  const userData = path.join(folder, `${name} data`);
  const withNode = (node) => ({
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    PNPM_HOME: prefix,
    CATKIT_USER_DATA: userData,
    PATH: [node, bin(prefix), process.env.PATH].join(path.delimiter),
  });
  const oldNode = nodeIn(`${name} node 24.1`);
  let env = withNode(oldNode);
  const add = (file) => {
    const [program, words] = install(file, prefix);
    shell(program, words, { env, cwd: home });
  };
  const catkit = (...words) =>
    shell(path.join(bin(prefix), windows ? "catkit.cmd" : "catkit"), words, { env, cwd: project });
  const { version: was } = (add(first), JSON.parse(catkit("version", "--json")));
  assert.equal(was, "1.0.0");

  const packs = path.join(folder, `${name} packs`);
  for (const client of ["claude", "cursor"]) {
    // Two quoted paths in one command are more than one for Windows' shell.
    const written = JSON.parse(catkit("setup", client, "--write", "--library", packs));
    assert.equal(written.note, undefined, written.note);
  }
  const { add: toml, note } = JSON.parse(catkit("setup", "codex"));
  assert.equal(note, undefined, note);
  const saved = () => {
    const entry = (file) =>
      JSON.parse(fs.readFileSync(path.join(project, file), "utf8")).mcpServers.catkit;
    // Strings and lists of them are the same in TOML as in JSON.
    const value = (key) => JSON.parse(new RegExp(`^${key} = (.+)$`, "m").exec(toml)[1]);
    return {
      claude: entry(".mcp.json"),
      cursor: entry(path.join(".cursor", "mcp.json")),
      codex: { command: value("command"), args: value("args") },
    };
  };
  console.log(name, saved());
  for (const entry of Object.values(saved()))
    assert(!JSON.stringify(entry).includes("node 24.1"), "no entry names a Node");

  /** Starts an entry with the few variables that MCP clients pass on. */
  const connect = async (entry) => {
    const client = new Client({ name: "setup test", version: "1.0.0" });
    await client.connect(
      new StdioClientTransport({
        ...entry,
        cwd: project,
        env: { ...getDefaultEnvironment(), PATH: env.PATH, CATKIT_USER_DATA: userData },
      }),
    );
    return client;
  };
  const start = async (entry, version) => {
    const client = await connect(entry);
    assert.equal(client.getServerVersion().version, version);
    const { content, isError } = await client.callTool({ name: "list_packs", arguments: {} });
    assert(!isError, JSON.stringify(content));
    await client.close();
  };
  try {
    // With their engines running, as after any use.
    for (const entry of Object.values(saved())) await start(entry, "1.0.0");

    add(second);
    fs.rmSync(oldNode, { recursive: true, maxRetries: 10, retryDelay: 200 });
    env = withNode(nodeIn(`${name} node 24.2`));
    for (const [client, entry] of Object.entries(saved())) {
      await start(entry, "1.1.0");
      console.log(`${name}: ${client}'s entry starts the update`);
    }
    if (name === "pnpm") powershell(env, project);
  } finally {
    catkit("stop", "--force");
    catkit("stop", "--force", "--library", packs);
  }
}

/** What docs/cli.md tells Windows users to type. */
function powershell(env, cwd) {
  const catkit = windows ? "catkit.cmd" : "catkit";
  for (const program of ["powershell", "pwsh"]) {
    const run = (script) =>
      spawnSync(program, ["-NoProfile", "-NonInteractive", "-Command", script], {
        env: { ...env, CATKIT_PACK: `Market ${program}` },
        cwd,
        encoding: "utf8",
      });
    if (run("exit 0").status !== 0) continue;
    const planned = run(`
      ${catkit} pack create "Market ${program}" | Out-Null
      '[{"name":"Crate","brief":"A wooden crate, 0.6 m wide"}]' > plan.json
      ${catkit} model plan --models "@plan.json"
      exit $LASTEXITCODE`);
    assert.equal(planned.status, 0, planned.stdout + planned.stderr);
    assert.equal(JSON.parse(planned.stdout).planned[0].name, "Crate");
    const inline = run(`${catkit} model plan --models '[{"name":"Barrel"}]'; exit $LASTEXITCODE`);
    // Windows' own PowerShell, and any that runs a .cmd file, takes the quotes out.
    if (inline.status !== 0) assert.match(inline.stdout, /put the JSON in a file/);
    console.log(`${program}: a plan in a file works; inline it ends with ${inline.status}`);
  }
}

try {
  for (const name of Object.keys(managers)) await survives(name);
} finally {
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

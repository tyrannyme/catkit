/**
 * Runs the tool-use evals: the real agent against stubbed tools, no CatKit window,
 * Blender or paid service needed.
 *   pnpm eval:tool-use [--case <name>]... [--samples N] [--model <id>]
 *     [--concurrency N] [--verbose]
 * It starts Eve's dev server itself, on a scratch data folder, with tool stubs
 * allowed, so it never touches the packs or the agent of a running CatKit. The model
 * runs on the Codex login in ~/.codex (CODEX_HOME to change it); a Claude model uses
 * the keys saved in this checkout's .catkit-data/providers.json. Defaults: 3 samples, GPT-6 Luna, and four
 * cases at a time. Prints each case's samples and a table when it ends.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { sweepTemporary, temporaryFolder } from "../src/main/temporary.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    case: { type: "string", multiple: true },
    samples: { type: "string" },
    model: { type: "string" },
    concurrency: { type: "string", default: "4" },
    verbose: { type: "boolean" },
  },
});

// It holds a copy of the saved keys, so one left by a run that was killed must go.
sweepTemporary();
const scratch = temporaryFolder("tool-use");
const resultsFile = path.join(scratch, "results.ndjson");
const token = crypto.randomBytes(24).toString("hex");
const ids = [...(values.case ?? []), ...positionals].map((name) =>
  name.startsWith("tool-use/") ? name : `tool-use/${name}`,
);

// Claude models read their key from the providers.json beside the data folder.
const savedKeys = path.join(root, ".catkit-data", "providers.json");
if (fs.existsSync(savedKeys)) fs.copyFileSync(savedKeys, path.join(scratch, "providers.json"));

const environment = {
  ...process.env,
  // Packs, the agent's token and its state live in the scratch folder.
  CATKIT_DATA_DIR: path.join(scratch, "packs-data"),
  CATKIT_EVE_TOKEN: token,
  EVE_EVAL_AUTH_TOKEN: token,
  CATKIT_EVAL_TOOL_STUBS: "1",
  CATKIT_TOOL_USE_RESULTS: resultsFile,
  CATKIT_APP_ROOT: root,
  CODEX_HOME: process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex"),
  ...(values.samples ? { CATKIT_EVAL_SAMPLES: values.samples } : {}),
  ...(values.model ? { CATKIT_EVAL_MODEL: values.model } : {}),
};

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

const eveBin = path.join(root, "node_modules/eve/bin/eve.js");
const port = await freePort();
const origin = `http://127.0.0.1:${port}`;
// Eve only grants stubs to a caller its channel authenticates, so the agent is started
// here, with this run's token, rather than evaluated through `eve eval`'s own server.
const agent = spawn(
  process.execPath,
  [eveBin, "dev", "--no-ui", "--host", "127.0.0.1", "--port", String(port)],
  {
    cwd: root,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: environment,
  },
);
// Kept to explain an early exit, such as Eve 1.0 refusing a second dev server for an
// agent folder that a running CatKit already serves.
let agentOutput = "";
for (const stream of [agent.stdout, agent.stderr])
  stream.on("data", (chunk) => {
    agentOutput = (agentOutput + chunk).slice(-4000);
  });
const stopAgent = () => {
  try {
    process.kill(-agent.pid, "SIGTERM");
  } catch {
    // Already gone.
  }
  // The tools started an engine for the scratch packs, which would wait for more work.
  spawnSync(
    process.execPath,
    [
      path.join(root, "bin/catkit.mjs"),
      "stop",
      "--force",
      "--library",
      environment.CATKIT_DATA_DIR,
    ],
    { stdio: "ignore", env: environment },
  );
};
process.on("SIGINT", () => {
  stopAgent();
  process.exit(130);
});

let status = 1;
try {
  const deadline = Date.now() + 180_000;
  for (;;) {
    if (agent.exitCode !== null)
      throw new Error(`The agent exited before it was ready:\n${agentOutput.trim()}`);
    const ready = await fetch(`${origin}/eve/v1/health`).then(
      (response) => response.ok,
      () => false,
    );
    if (ready) break;
    if (Date.now() > deadline) throw new Error("The agent did not become ready in 3 minutes.");
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const result = spawnSync(
    process.execPath,
    [
      eveBin,
      "eval",
      "--url",
      origin,
      ...(ids.length ? ids : ["tool-use"]),
      "--max-concurrency",
      values.concurrency,
      ...(values.verbose ? ["--verbose"] : []),
    ],
    { cwd: root, stdio: "inherit", env: environment },
  );
  if (result.error) throw result.error;
  status = result.status ?? 1;

  if (fs.existsSync(resultsFile)) {
    const rows = fs
      .readFileSync(resultsFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .sort((a, b) => a.id.localeCompare(b.id));
    const pad = (text, width) => String(text).padEnd(width);
    console.log(`\n${pad("case", 34)}${pad("kind", 9)}${pad("passed", 8)}model`);
    for (const row of rows) {
      const passed = row.ran - row.failed;
      const errored = row.outcomes.length - row.ran;
      const verdict = row.ran > 0 && row.failed * 2 < row.ran ? "ok" : "FAIL";
      console.log(
        `${pad(row.id, 34)}${pad(row.kind, 9)}${pad(`${passed}/${row.ran}`, 8)}${row.model}` +
          `${errored ? ` (${errored} errored)` : ""}  ${verdict}`,
      );
      row.outcomes.forEach((outcome, index) => {
        const result = outcome.error
          ? `error: ${outcome.error}`
          : outcome.problems.length
            ? `FAIL ${outcome.problems.join("; ")}`
            : "pass";
        console.log(
          `    ${index + 1}. ${result}${outcome.calls ? `\n       ${outcome.calls}` : ""}`,
        );
      });
    }
  }
} finally {
  stopAgent();
  fs.rmSync(scratch, { recursive: true, force: true });
}
process.exitCode = status;

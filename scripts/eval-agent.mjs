import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
// The development app keeps its data, token and agent port in this checkout.
const userData = process.env.CATKIT_USER_DATA ?? path.join(root, ".catkit-data");
// Read the local app credential into the child environment, never stdout or argv.
const token =
  process.env.EVE_EVAL_AUTH_TOKEN ??
  fs.readFileSync(path.join(userData, "eve-token"), "utf8").trim();
const args = process.argv.slice(2);
const result = spawnSync(
  process.execPath,
  [
    path.join(root, "node_modules/eve/bin/eve.js"),
    "eval",
    "--url",
    `http://127.0.0.1:${JSON.parse(fs.readFileSync(path.join(userData, "ports.json"), "utf8")).eve}`,
    ...(args.length ? args : ["visual-context"]),
  ],
  {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, EVE_EVAL_AUTH_TOKEN: token },
  },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;

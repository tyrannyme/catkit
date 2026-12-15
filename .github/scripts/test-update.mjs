// Updates an installed CatKit for real: node test-update.mjs <installed catkit.exe> <folder with the installer>
// A local feed offers that installer as version 999.0.0. CatKit must find it, download it, install it and reopen.
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const [app, packages] = process.argv.slice(2);
const installed = path.dirname(app);

async function until(what, check, seconds = 120) {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    const result = await Promise.resolve()
      .then(check)
      .catch(() => undefined);
    if (result) return result;
    await delay(250);
  }
  throw new Error(`CatKit never ${what}.`);
}

const feed = http.createServer((request, response) => {
  const name = path.basename(new URL(request.url, "http://localhost").pathname);
  const file = path.join(packages, name);
  if (!fs.existsSync(file)) return response.writeHead(404).end();
  if (name === "latest.yml") {
    const yaml = fs.readFileSync(file, "utf8").replace(/^version: .*$/m, "version: 999.0.0");
    return response.end(yaml);
  }
  const { size } = fs.statSync(file);
  response.writeHead(200, { "Content-Length": size });
  fs.createReadStream(file).pipe(response);
});
await new Promise((resolve) => feed.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${feed.address().port}`;
fs.writeFileSync(
  path.join(installed, "resources", "app-update.yml"),
  JSON.stringify({ provider: "generic", url, updaterCacheDirName: "catkit-updater" }),
);
// The installer replaces every file, so this one's absence shows it ran.
const old = path.join(installed, "old-file.txt");
fs.writeFileSync(old, "from the old version");

const starts = (folder) =>
  fs
    .readFileSync(path.join(folder, "agent.log"), { encoding: "utf8", flag: "a+" })
    .split("Agent ready.").length - 1;
const data = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-update-"));
const child = spawn(app, ["--remote-debugging-port=0"], {
  env: { ...process.env, CATKIT_START_HIDDEN: "1", CATKIT_USER_DATA: data },
  stdio: "inherit",
});
// A failed check must not leave it running.
process.once("exit", () => child.kill());
const exited = new Promise((resolve) => child.once("exit", resolve));

const page = await until("opened its window", async () => {
  const [port] = fs.readFileSync(path.join(data, "DevToolsActivePort"), "utf8").split("\n");
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  return targets.find(({ type }) => type === "page");
});
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
let messages = 0;
const evaluate = (expression) =>
  new Promise((resolve) => {
    const id = ++messages;
    socket.addEventListener("message", function listen({ data: text }) {
      const message = JSON.parse(text);
      if (message.id !== id) return;
      socket.removeEventListener("message", listen);
      resolve(message.result?.result?.value);
    });
    const params = { expression, awaitPromise: true, returnByValue: true };
    socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params }));
  });
const status = async () => (await evaluate("window.catkit.updateState()"))?.status;

await until("offered the update", async () => (await status()) === "available");
console.log("ok: CatKit offers the update");
void evaluate("window.catkit.downloadUpdate()");
await until("downloaded the update", async () => (await status()) === "ready");
console.log("ok: CatKit downloads the update");
const before = starts(data);
void evaluate("window.catkit.installUpdate()");
await exited;
await until("installed the update", () => !fs.existsSync(old) && fs.existsSync(app));
console.log("ok: CatKit installs the update");

// It reopens as a person would open it, on their own data, or with this run's environment.
const own = path.join(process.env.APPDATA, "CatKit");
await until("reopened", () => starts(own) > 0 || starts(data) > before);
console.log("ok: CatKit reopens after the update");
feed.close();
feed.closeAllConnections();
socket.close();

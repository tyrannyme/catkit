import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { BrowserWindow } from "electron";
import { saveEndpoint } from "../../agent/lib/provider-settings.ts";
import { eveMessageBody } from "../shared/chat-message.ts";

const picture =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/** Sends the agent a picture and waits for it at a model server that stands in for a real one. */
async function pictureArrives(agent: string, token: string, dataDir: string): Promise<true> {
  let seen = () => {};
  const arrived = new Promise<void>((resolve) => (seen = resolve));
  const model = http.createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    if (Buffer.concat(chunks).includes(picture)) seen();
    response.writeHead(200, { "content-type": "text/event-stream" });
    const choices = [{ index: 0, delta: { content: "I see it." }, finish_reason: "stop" }];
    response.end(`data: ${JSON.stringify({ id: "1", choices })}\n\ndata: [DONE]\n\n`);
  });
  model.listen(0, "127.0.0.1");
  await once(model, "listening");
  try {
    const { port } = model.address() as AddressInfo;
    const name = saveEndpoint(dataDir, "smoke-test", `http://127.0.0.1:${port}/v1`);
    const file = { type: "file" as const, mediaType: "image/png", filename: "dot.png" };
    const data = `data:image/png;base64,${picture}`;
    const response = await fetch(`${agent}/eve/v1/session`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(
        eveMessageBody(`${name}/eyes`, "What is this?", [{ ...file, data }], {}),
      ),
    });
    if (!response.ok) throw new Error(await response.text());
    await Promise.race([
      arrived,
      delay(30_000, undefined, { ref: false }).then(() => {
        throw new Error("The agent's model was asked nothing, or got no picture.");
      }),
    ]);
    return true;
  } finally {
    model.closeAllConnections();
    model.close();
  }
}

/**
 * `catkit --smoke`: starts CatKit hidden on a new data folder in the system's temp folder,
 * waits for the window, the agent, a picture sent to it and the engine, and says whether they
 * came up. It proves a built package works.
 */
export async function smokeTest(options: {
  window: BrowserWindow;
  agentReady(): Promise<boolean>;
  agent: { origin: string; token: string };
  /** Starts the engine as the first tool call would. */
  startEngine(): Promise<unknown>;
  dataDir: string;
  timeoutMs?: number;
}): Promise<boolean> {
  const checks = {
    // The sample pack's models reach the screen through the store, IPC and the renderer.
    window: () =>
      options.window.webContents.executeJavaScript(
        `document.querySelector(".app-bar") !== null &&
          window.catkit.listPacks().then((packs) => packs.length > 0)`,
      ) as Promise<boolean>,
    agent: options.agentReady,
    picture: async () =>
      (await options.agentReady()) &&
      pictureArrives(options.agent.origin, options.agent.token, options.dataDir),
    engine: () => options.startEngine().then(() => true),
  };
  const deadline = Date.now() + (options.timeoutMs ?? 120_000);
  const results = await Promise.all(
    Object.entries(checks).map(async ([name, check]) => {
      const started = Date.now();
      let problem: unknown;
      while (Date.now() < deadline) {
        if (await check().catch((error: unknown) => void (problem = error))) {
          console.log(`[catkit] Smoke test: ${name} ready after ${Date.now() - started} ms.`);
          return true;
        }
        await delay(250);
      }
      console.error(`[catkit] Smoke test: the ${name} never became ready.`, problem ?? "");
      return false;
    }),
  );
  const session = options.window.webContents.session;
  const dictionaries = session.getSpellCheckerLanguages();
  if (dictionaries.length)
    console.error("[catkit] Unexpected spelling dictionaries:", dictionaries);
  const passed = results.every(Boolean) && !dictionaries.length;
  if (!passed) {
    const log = path.join(options.dataDir, "agent.log");
    if (fs.existsSync(log)) console.error(fs.readFileSync(log, "utf8").slice(-4000));
  }
  console.log(`[catkit] Smoke test ${passed ? "passed" : "failed"}.`);
  return passed;
}

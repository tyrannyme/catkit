import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import agent from "../agent/agent.ts";
import hook from "../agent/hooks/model-selection.ts";
import { eveMessageBody } from "../src/shared/chat-message.ts";
import type { ConductorModelId } from "../src/shared/models.ts";
import { consumed, resolveDynamic } from "./eve-events.ts";

const { ContextContainer, contextStorage } = await import(
  new URL("context/container.js", import.meta.resolve("eve")).href
);

type Selection = { model: { modelId: string }; reasoning?: string };

async function select(model: ConductorModelId, reasoning?: string): Promise<Selection> {
  const body = eveMessageBody(model, "Build a crate", [], reasoning ? { reasoning } : {});
  const message = body.message[0]!;
  if (message.type !== "text") throw new Error("Missing text");
  await hook.events?.["delivery.consumed"]?.(consumed(message.text), {} as never);
  return resolveDynamic<Selection>(agent.model, { session: { id: "session" } });
}

test("the composer's effort reaches Codex and Claude; OpenCode Go keeps its default", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-reasoning-"));
  const previousData = process.env.CATKIT_DATA_DIR;
  try {
    process.env.CATKIT_DATA_DIR = path.join(directory, "packs-data");
    fs.writeFileSync(
      path.join(directory, "providers.json"),
      JSON.stringify({ anthropicKey: "sk-ant-test-value", opencodeGoKey: "sk-opencode-test" }),
    );
    await contextStorage.run(new ContextContainer(), async () => {
      assert.equal((await select("gpt-6-luna")).reasoning, "high");
      assert.equal((await select("gpt-6-luna", "xhigh")).reasoning, "xhigh");
      const terra = await select("gpt-6.1-terra", "xhigh");
      assert.equal(terra.model.modelId, "gpt-6.1-terra");
      assert.equal(terra.reasoning, "xhigh");
      assert.equal((await select("claude-haiku-5-5")).reasoning, "high");
      assert.equal((await select("claude-haiku-5-5", "low")).reasoning, "low");
      assert.equal((await select("claude-haiku-5-5", "galaxy")).reasoning, "high");
      assert.equal((await select("opencode-go/kimi-k3", "xhigh")).reasoning, undefined);
    });
  } finally {
    if (previousData === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previousData;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

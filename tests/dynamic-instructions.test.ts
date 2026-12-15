import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import guidance from "../agent/instructions/model-guidance.ts";
import hook from "../agent/hooks/model-selection.ts";
import { guidanceByModel, guidanceForModel } from "../agent/lib/instruction-guidance.ts";
import { consumed, resolveDynamic } from "./eve-events.ts";

const { ContextContainer, contextStorage } = await import(
  new URL("context/container.js", import.meta.resolve("eve")).href
);

const resolve = () => resolveDynamic<{ content: string }>(guidance);

async function receive(model: string): Promise<void> {
  await hook.events?.["delivery.consumed"]?.(
    consumed(`<catkit-model>${model}</catkit-model>\nMake an asset`),
    {} as never,
  );
}

test("shared tool contract and distinct model guidance are available", async () => {
  const basePath = fileURLToPath(new URL("../agent/instructions.md", import.meta.url));
  const base = await readFile(basePath, "utf8");
  assert.match(base, /\.blend/);
  assert.match(base, /ready/);
  assert.match(base, /sceneId/);
  const sizes = Object.values(guidanceByModel).map((text) => text.length);
  assert.ok(sizes[0]! < sizes[1]! && sizes[1]! < sizes[2]!, "Astra < Sol < Luna");
});

test("turn instructions follow the live model, including a switch in one session", async () => {
  await contextStorage.run(new ContextContainer(), async () => {
    for (const model of ["gpt-6-luna", "gpt-6.3-astra", "gpt-6.1-sol", "gpt-6.1-terra"] as const) {
      await receive(model);
      assert.equal(resolve().content, guidanceForModel(model));
    }
  });
});

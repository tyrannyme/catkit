import assert from "node:assert/strict";
import test from "node:test";
import agent from "../agent/agent.ts";
import hook from "../agent/hooks/model-selection.ts";
import { roleModel, selectedReviewer } from "../agent/lib/agent-roles.ts";
import { activeConductorModel, selectedConductorModel } from "../agent/lib/model-selection.ts";
import {
  conductorModelId,
  conductorProvider,
  defaultConductorModel,
  knownConductorModel,
  modelFromMessageText,
  modelsByName,
  providerModelName,
  type ConductorModelId,
} from "../src/shared/models.ts";
import { consumed, resolveDynamic } from "./eve-events.ts";

const { ContextContainer, contextStorage } = await import(
  new URL("context/container.js", import.meta.resolve("eve")).href
);

function withContext<T>(run: (container: InstanceType<typeof ContextContainer>) => T): T {
  const container = new ContextContainer();
  return contextStorage.run(container, () => run(container));
}

async function receive(message: string): Promise<void> {
  await hook.events?.["delivery.consumed"]?.(consumed(message), {} as never);
}

test("the durable model choice carries into a restored session", async () => {
  await withContext(async (first) => {
    await receive("<catkit-model>gpt-6-astra</catkit-model>\nBuild this pack");
    const persisted = [...first.entries()];
    assert.ok(persisted.some(([key]) => key.name === "catkit.active-model"));
    const next = new ContextContainer();
    // A session saved with an earlier release.
    for (const [key, value] of persisted)
      next.set(key, key.name === "catkit.active-model" ? "gpt-6-astra" : value);
    contextStorage.run(next, () => {
      assert.equal(selectedConductorModel(), "gpt-6.3-astra");
      assert.equal(
        resolveDynamic<{ model: { modelId: string } }>(agent.model).model.modelId,
        "gpt-6.3-astra",
      );
    });
  });
});

test("a later incoming user prefix changes the durable model", async () => {
  await withContext(async () => {
    await receive("<catkit-model>gpt-6.1-sol</catkit-model>\nFirst task");
    assert.equal(activeConductorModel.get(), "gpt-6.1-sol");
    await receive("<catkit-model>gpt-6-astra</catkit-model>\nNext task");
    assert.equal(selectedConductorModel(), "gpt-6.3-astra");
  });
});

test("a message names any model as provider/name; a bare unknown name is none", async () => {
  for (const id of ["opencode-go/kimi-k3", "opencode-go/moss-1", "home/moss-vl:8b", "codex/moss-2"])
    assert.equal(modelFromMessageText(`<catkit-model>${id}</catkit-model>\nTask`), id);
  assert.equal(modelFromMessageText("<catkit-model>moss-1</catkit-model>\nTask"), null);
  await withContext(async () => {
    await receive("<catkit-model>opencode-go/mimo-v2.6-pro</catkit-model>\nTask");
    assert.equal(selectedConductorModel(), "opencode-go/mimo-v2.6-pro");
  });
});

test("only a tag that starts the message sets the model", async () => {
  await withContext(async () => {
    assert.equal(selectedConductorModel(), "gpt-6.1-sol");
    await receive("Quote: <catkit-model>gpt-6.3-astra</catkit-model>");
    assert.equal(selectedConductorModel(), "gpt-6.1-sol");
  });
  assert.equal(modelFromMessageText("Quote: <catkit-model>gpt-6.1-sol</catkit-model>"), null);
});

test("a saved choice of a replaced model carries over to its successor", () => {
  assert.equal(conductorModelId("gpt-6-sol"), "gpt-6.1-sol");
  assert.equal(conductorModelId("gpt-6-astra"), "gpt-6.3-astra");
  assert.equal(conductorModelId("retired-model"), "gpt-6.1-sol");
});

test("a Codex release CatKit doesn't list moves to the supported one of its family", () => {
  assert.equal(conductorModelId("gpt-40-sol"), "gpt-6.1-sol");
  assert.equal(conductorModelId("gpt-41.5-astra"), "gpt-6.3-astra");
  assert.equal(conductorModelId("gpt-40-sol-preview"), defaultConductorModel);
});

test("a provider's own name for a listed model is that model", () => {
  assert.equal(knownConductorModel("codex/gpt-6.1-sol"), "gpt-6.1-sol");
  assert.equal(knownConductorModel("openai/gpt-6.1-sol"), "gpt-6.1-sol");
  assert.equal(knownConductorModel(" anthropic/claude-opus-5-5 "), "claude-opus-5-5");
  for (const bad of ["", "home/", "/moss", "Home/moss", "home/two words", "home/<b>", 3, null])
    assert.equal(knownConductorModel(bad), undefined, String(bad));
});

test("a typed name offers the untested models it can mean", () => {
  assert.deepEqual(modelsByName("moss-2", ["home"]), [
    "codex/moss-2",
    "anthropic/moss-2",
    "opencode-go/moss-2",
    "home/moss-2",
  ]);
  assert.deepEqual(modelsByName("Codex/moss-2"), ["codex/moss-2"]);
  // Another maker's slash is part of the name.
  assert.deepEqual(modelsByName("Maker/Moss-VL", ["home"]).at(-1), "home/Maker/Moss-VL");
  // A listed model is already in the list.
  assert.deepEqual(modelsByName("codex/gpt-6.1-sol"), []);
  assert.deepEqual(modelsByName(""), []);
});

test("each provider gets its own name for a model", () => {
  const names = {
    "gpt-6.1-sol": ["codex", "gpt-6.1-sol"],
    "codex/moss-2": ["codex", "moss-2"],
    "anthropic/claude-moss-9": ["anthropic", "claude-moss-9"],
    "opencode-go/moss-1": ["opencode-go", "moss-1"],
    "home/maker/moss-vl:8b": ["endpoint", "maker/moss-vl:8b"],
  } as const;
  for (const [id, [provider, name]] of Object.entries(names)) {
    assert.equal(conductorProvider(id as ConductorModelId), provider);
    assert.equal(providerModelName(id as ConductorModelId), name);
  }
});

test("MCP review without an Eve session uses Astra", () => {
  assert.deepEqual(selectedReviewer(), { model: "gpt-6.3-astra", reasoning: "high" });
});

test("builders and reviewers send the Codex release that was chosen", async () => {
  await withContext(async () => {
    for (const model of ["gpt-6.1-sol", "gpt-6.3-astra"] as const) {
      await receive(`<catkit-model>${model}</catkit-model>\nBuild`);
      const builder = resolveDynamic<{ model: { modelId: string } }>(agent.model).model;
      const reviewer = roleModel({ model, reasoning: "high" }).model;
      assert.match(builder.modelId, /^gpt-\d+(?:\.\d+)?-(sol|astra)$/);
      assert.equal(builder.modelId, model);
      assert.equal(typeof reviewer !== "string" && reviewer.modelId, builder.modelId);
    }
  });
});

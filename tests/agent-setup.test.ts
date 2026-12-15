import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import hook from "../agent/hooks/model-selection.ts";
import {
  selectedImageModel,
  selectedResearch,
  selectedReviewer,
} from "../agent/lib/agent-roles.ts";
import { readyReviewer } from "../agent/lib/ready-review.ts";
import { webResearcher } from "../agent/tools/web_search.ts";
import {
  builtInSetups,
  defaultRoles,
  messageRoles,
  parseRoles,
  parseSetups,
  rolesContext,
  roleChoice,
  rolesProviders,
  sameRoles,
} from "../src/shared/agent-setup.ts";
import { eveMessageBody, messageContext } from "../src/shared/chat-message.ts";
import { consumed } from "./eve-events.ts";

const { ContextContainer, contextStorage } = await import(
  new URL("context/container.js", import.meta.resolve("eve")).href
);

const claudeSetup = builtInSetups.find((setup) => setup.id === "claude-frontier")!;

async function receive(context: Record<string, unknown>): Promise<void> {
  const message = eveMessageBody("gpt-6-luna", "Build a crate", [], context).message[0]!;
  if (message.type !== "text") throw new Error("Missing text");
  await hook.events?.["delivery.consumed"]?.(consumed(message.text), {} as never);
}

/** Saves an Anthropic key and records each Anthropic request body, answering 401. */
function anthropicRequests(t: TestContext): unknown[] {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-agent-setup-"));
  const previousData = process.env.CATKIT_DATA_DIR;
  const previousFetch = globalThis.fetch;
  process.env.CATKIT_DATA_DIR = path.join(directory, "packs-data");
  fs.writeFileSync(
    path.join(directory, "providers.json"),
    JSON.stringify({ anthropicKey: "sk-ant-test-value" }),
  );
  const bodies: unknown[] = [];
  globalThis.fetch = async (input, init) => {
    assert.match(String(input), /anthropic\.com/);
    bodies.push(JSON.parse(String(init?.body)));
    return new Response("{}", { status: 401 });
  };
  t.after(() => {
    globalThis.fetch = previousFetch;
    if (previousData === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previousData;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return bodies;
}

test("built-in setups are valid, and the default matches CatKit's Codex roles", () => {
  for (const setup of builtInSetups) assert.ok(sameRoles(parseRoles(setup.roles), setup.roles));
  assert.deepEqual(defaultRoles, {
    builder: { model: "gpt-6.1-sol", reasoning: "high" },
    reviewer: { model: "gpt-6.1-sol", reasoning: "high" },
    research: "codex",
    reviewUnavailable: "keep",
    skipReview: false,
    images: { model: "openai/gpt-image-2.5-sunburst" },
  });
  assert.deepEqual([...rolesProviders(claudeSetup.roles)], ["anthropic"]);
  // A setup with a model of the person's own needs that server, by its name.
  const own = { ...claudeSetup.roles, builder: roleChoice("home/moss-vl:8b", "high") };
  assert.deepEqual(parseRoles(own), own);
  assert.equal(own.builder.reasoning, null);
  assert.deepEqual([...rolesProviders(own)], ["home", "anthropic"]);
});

test("stored roles keep what they can read and fall back for the rest", () => {
  assert.deepEqual(
    parseRoles({
      builder: { model: "opencode-go/kimi-k3", reasoning: "xhigh" },
      reviewer: { model: "gpt-6-sol", reasoning: "galaxy" },
      research: "opencode-go",
      reviewUnavailable: "ready",
    }),
    {
      // OpenCode Go models keep their own reasoning default.
      builder: { model: "opencode-go/kimi-k3", reasoning: null },
      // A replaced model carries over to its successor at the recommended effort.
      reviewer: { model: "gpt-6.1-sol", reasoning: "high" },
      research: "codex",
      reviewUnavailable: "ready",
      skipReview: false,
      images: { model: "openai/gpt-image-2.5-sunburst" },
    },
  );
  assert.deepEqual(parseRoles("nonsense"), defaultRoles);
  assert.deepEqual(
    parseSetups([
      { id: "user-1", name: " Mine ", roles: claudeSetup.roles },
      { id: "user-2", name: "  " },
      null,
    ]).map(({ id, name }) => [id, name]),
    [["user-1", "Mine"]],
  );
});

test("a message carries the reviewer, research and fallback; older messages get the defaults", () => {
  const sent = eveMessageBody("claude-opus-5-5", "Hi", [], {
    roles: rolesContext(claudeSetup.roles),
  }).message[0]!;
  assert.equal(sent.type, "text");
  const { builder: _builder, ...expected } = claudeSetup.roles;
  assert.deepEqual(messageRoles(messageContext(sent.type === "text" ? sent.text : "")), expected);
  assert.deepEqual(messageRoles(undefined), {
    reviewer: { model: "gpt-6.3-astra", reasoning: "high" },
    research: "codex",
    reviewUnavailable: "keep",
    skipReview: false,
    images: { model: "openai/gpt-image-2.5-sunburst" },
  });
});

test("the concept image model defaults for older setups and keeps a custom choice", () => {
  const { images: _images, ...older } = claudeSetup.roles;
  // Setups and messages saved before the image role draw with the default.
  assert.deepEqual(parseRoles(older).images, { model: "openai/gpt-image-2.5-sunburst" });
  assert.equal(
    messageRoles({ roles: rolesContext(older as never) }).images.model,
    "openai/gpt-image-2.5-sunburst",
  );
  for (const setup of builtInSetups)
    assert.equal(setup.roles.images.model, "openai/gpt-image-2.5-sunburst");
  assert.equal(
    parseRoles({ images: { model: "not a model id" } }).images.model,
    "openai/gpt-image-2.5-sunburst",
  );

  const custom = { ...claudeSetup.roles, images: { model: "google/gemini-nano-banana-2.1" } };
  const [saved] = parseSetups(
    JSON.parse(JSON.stringify([{ id: "user-1", name: "Mine", roles: custom }])),
  );
  assert.deepEqual(saved!.roles, custom);
  const sent = eveMessageBody("claude-opus-5-5", "Hi", [], { roles: rolesContext(custom) })
    .message[0]!;
  assert.equal(
    messageRoles(messageContext(sent.type === "text" ? sent.text : "")).images.model,
    "google/gemini-nano-banana-2.1",
  );
});

test("generation uses the image model the latest message chose", () =>
  contextStorage.run(new ContextContainer(), async () => {
    assert.equal(selectedImageModel(), "openai/gpt-image-2.5-sunburst");
    await receive({ roles: { images: { model: "openai/gpt-image-2.5-flare" } } });
    assert.equal(selectedImageModel(), "openai/gpt-image-2.5-flare");
    await receive({});
    assert.equal(selectedImageModel(), "openai/gpt-image-2.5-sunburst");
  }));

test("the chosen reviewer judges with its model and effort", (t) => {
  const requests = anthropicRequests(t);
  return contextStorage.run(new ContextContainer(), async () => {
    assert.deepEqual(selectedReviewer(), { model: "gpt-6.3-astra", reasoning: "high" });
    await receive({
      roles: {
        ...rolesContext(claudeSetup.roles),
        reviewer: { model: "claude-opus-5-5", reasoning: "xhigh" },
      },
    });
    assert.deepEqual(selectedReviewer(), { model: "claude-opus-5-5", reasoning: "xhigh" });
    await assert.rejects(
      readyReviewer.judge({
        system: "Review",
        prompt: "Is it ready?",
        images: [],
        reviewer: selectedReviewer(),
      }),
      /Anthropic rejected the saved API key/,
    );
    const body = requests[0] as { model: string; output_config?: { effort?: string } };
    assert.equal(body.model, "claude-opus-5-5");
    assert.equal(body.output_config?.effort, "xhigh");
    // A message without roles returns to the defaults.
    await receive({});
    assert.equal(selectedReviewer().model, "gpt-6.3-astra");
  });
});

test("web research uses the chosen provider's own search", (t) => {
  const requests = anthropicRequests(t);
  return contextStorage.run(new ContextContainer(), async () => {
    assert.equal(selectedResearch(), "codex");
    await receive({ roles: rolesContext(claudeSetup.roles) });
    assert.equal(selectedResearch(), "anthropic");
    await assert.rejects(
      webResearcher.research("How tall is a market stall?"),
      /Anthropic rejected the saved API key/,
    );
    const body = requests[0] as { model: string; tools: Array<{ type: string; name: string }> };
    assert.equal(body.model, "claude-sonnet-5-5");
    assert.deepEqual(
      body.tools.map(({ type, name }) => [type, name]),
      [["web_search_20260209", "web_search"]],
    );
  });
});

test("built-in setups pair builders and reviewers for frontier and budget work", () => {
  assert.deepEqual(
    builtInSetups.map(({ name, roles }) => [
      name,
      roles.builder.model,
      roles.reviewer.model,
      roles.research,
    ]),
    [
      ["Codex frontier", "gpt-6.3-astra", "gpt-6.3-astra", "codex"],
      ["Codex budget", "gpt-6.1-sol", "gpt-6.1-sol", "codex"],
      ["Claude frontier", "claude-opus-5-5", "claude-opus-5-5", "anthropic"],
      ["Claude budget", "claude-sonnet-5-5", "claude-opus-5-5", "anthropic"],
      ["Mixed frontier", "gpt-6.3-astra", "claude-opus-5-5", "codex"],
      ["Mixed budget", "gpt-6.1-sol", "claude-opus-5-5", "codex"],
    ],
  );
  assert.equal(defaultRoles.builder.model, "gpt-6.1-sol");
});

test("a chosen image model doesn't turn a built-in setup into a custom one", () => {
  const [setup] = builtInSetups;
  assert.ok(
    sameRoles({ ...setup!.roles, images: { model: "recraft/recraft-v4.1" } }, setup!.roles),
  );
});

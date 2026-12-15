import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { streamText, tool } from "ai";
import { z } from "zod";
import { roleModel, streamErrors } from "../agent/lib/agent-roles.ts";
import { endpointModels } from "../agent/lib/endpoint.ts";
import { saveEndpoint, savedProviderSettings } from "../agent/lib/provider-settings.ts";
import { changeSetting, rolesFor } from "../src/engine/settings.ts";
import { fakeEndpoint, type Answer, type ChatRequest } from "./fake-endpoint.ts";

/** A settings folder of its own, and an endpoint called `home` in it. */
async function atHome(
  answer: (request: ChatRequest) => Answer,
  run: (folder: string, server: Awaited<ReturnType<typeof fakeEndpoint>>) => Promise<void>,
  key?: string,
) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-endpoint-"));
  const before = process.env.CATKIT_SETTINGS_DIR;
  process.env.CATKIT_SETTINGS_DIR = folder;
  const server = await fakeEndpoint(answer, key ? { key } : {});
  try {
    saveEndpoint(folder, "home", server.url);
    await run(folder, server);
  } finally {
    server.close();
    if (before === undefined) delete process.env.CATKIT_SETTINGS_DIR;
    else process.env.CATKIT_SETTINGS_DIR = before;
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

const ask = async (model: string) => {
  const errors = streamErrors();
  const result = streamText({
    ...roleModel({ model: model as "home/moss", reasoning: null }),
    prompt: "Look at the crate.",
    tools: { look: tool({ inputSchema: z.object({}) }) },
    onError: errors.onError,
    maxRetries: 0,
  });
  return { text: await errors.read(result.text), calls: await result.toolCalls };
};

test("a local model answers with tool calls, with no key and no account", async () => {
  await atHome(
    () => ({ calls: [{ name: "look", input: {} }] }),
    async (_folder, server) => {
      assert.deepEqual(await endpointModels("home"), ["moss-vl:8b"]);
      const { calls } = await ask("home/moss-vl:8b");
      assert.equal(calls[0]!.toolName, "look");
      assert.equal(server.requests[0]!.model, "moss-vl:8b");
      assert.equal(server.requests[0]!.tools![0]!.function.name, "look");
    },
  );
});

test("a server that counts its tool calls from zero each time gets an ID for every one", async () => {
  await atHome(
    () => ({
      calls: [
        { name: "look", input: {} },
        { name: "look", input: {} },
      ],
    }),
    async () => {
      const ids = [...(await ask("home/moss")).calls, ...(await ask("home/moss")).calls].map(
        ({ toolCallId }) => toolCallId,
      );
      assert.equal(new Set(ids).size, 4);
      for (const id of ids) assert.match(id, /^[a-zA-Z0-9]{9}$/);
    },
  );
});

test("a model without vision or tool calling is named as what is wrong", async () => {
  for (const [status, body] of [
    [400, { error: { message: "moss does not support tools" } }],
    [500, { error: { message: "image input is not supported - you may need the mmproj" } }],
    [400, { error: "Model does not support images. Please use a model that does." }],
    [404, { error: { message: "No endpoints found that support image input" } }],
  ] as const)
    await atHome(
      () => ({ status, body }),
      async () => {
        await assert.rejects(
          ask("home/moss"),
          /^Error: home\/moss can’t do this work\. Building and reviewing need a model with vision and tool calling.*Choose another model\.$/,
        );
      },
    );
});

test("other refusals keep the provider's own words", async () => {
  const answers: Answer[] = [
    { status: 404, body: { error: { message: "model 'moss' not found" } } },
    { status: 400, body: { error: "The prompt is longer than the context." } },
  ];
  await atHome(
    () => answers.shift()!,
    async () => {
      await assert.rejects(ask("home/moss"), /home\/moss wasn’t found.*model 'moss' not found/);
      await assert.rejects(ask("home/moss"), /^\w+: The prompt is longer than the context\.$/);
    },
  );
});

test("an unknown endpoint, a stopped server and a missing key each say what to do", async () => {
  await atHome(
    () => ({ text: "Hello" }),
    async (folder, server) => {
      await assert.rejects(ask("attic/moss"), /No model provider called attic is set up/);
      await assert.rejects(endpointModels("home"), /home asks for an API key/);
      saveEndpoint(folder, "home", server.url, "wrong");
      await assert.rejects(ask("home/moss"), /home rejected the saved API key/);
      saveEndpoint(folder, "home", server.url, "right");
      assert.equal((await ask("home/moss")).text, "Hello");
      server.close();
      await assert.rejects(
        endpointModels("home"),
        /Nothing answers at http:\/\/127\.0\.0\.1:\d+\/v1\. Start home’s server/,
      );
    },
    "right",
  );
});

test("endpoints are saved by name, beside the keys and without losing them", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-endpoint-"));
  try {
    fs.writeFileSync(path.join(folder, "providers.json"), JSON.stringify({ tripoKey: "tsk_1" }));
    assert.equal(saveEndpoint(folder, "My Server", "http://localhost:11434", " k "), "my-server");
    const saved = () => savedProviderSettings(folder);
    assert.deepEqual(saved(), {
      tripoKey: "tsk_1",
      endpoints: { "my-server": { baseUrl: "http://localhost:11434/v1", key: "k" } },
    });
    // Its key stays while the address does, and is never sent to another one.
    saveEndpoint(folder, "my-server", "http://localhost:11434/v1/chat/completions");
    assert.equal(saved().endpoints!["my-server"]!.key, "k");
    saveEndpoint(folder, "my-server", "https://moss.example/api/v3/");
    assert.deepEqual(saved().endpoints!["my-server"], { baseUrl: "https://moss.example/api/v3" });
    saveEndpoint(folder, "my-server", null);
    assert.deepEqual(saved(), { tripoKey: "tsk_1", endpoints: {} });
    for (const name of ["", "a/b", "codex", "openai", "Anthropic"])
      assert.throws(() => saveEndpoint(folder, name, "http://localhost:1/v1"), name);
    assert.throws(() => saveEndpoint(folder, "home", "localhost:11434"), /isn't a web address/);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test("the command saves an endpoint, and review.model takes any model by name", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-endpoint-"));
  try {
    changeSetting(folder, "endpoints.home", "http://localhost:8080");
    assert.deepEqual(savedProviderSettings(folder).endpoints, {
      home: { baseUrl: "http://localhost:8080/v1" },
    });
    const settings = changeSetting(folder, "review.model", "home/moss-vl:8b");
    assert.deepEqual(rolesFor(settings, "model").reviewer, {
      model: "home/moss-vl:8b",
      reasoning: null,
    });
    assert.throws(
      () => rolesFor(changeSetting(folder, "review.model", "moss"), "model"),
      /No model CatKit can use is chosen/,
    );
    changeSetting(folder, "endpoints.home", "null");
    assert.deepEqual(savedProviderSettings(folder).endpoints, {});
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { ZodType } from "zod";
import {
  addModel,
  addModelReference,
  addReference,
  addRevision,
  createPack,
  getPack,
  saveCapture,
} from "../src/main/store.ts";
import generateReference from "../agent/tools/generate_reference_image.ts";
import { rememberAgentRoles } from "../agent/lib/agent-roles.ts";
import {
  generationReferencesSchema,
  resolveGenerationReferences,
} from "../agent/lib/generation-references.ts";
import { defaultRoles, rolesContext } from "../src/shared/agent-setup.ts";
import { eveMessageBody } from "../src/shared/chat-message.ts";
import { defaultImageModel } from "../src/shared/image-models.ts";

const { ContextContainer, contextStorage } = await import(
  new URL("context/container.js", import.meta.resolve("eve")).href
);

const pixel =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
const imageUrl = `data:image/png;base64,${pixel}`;
const providerModel = "openai/gpt-image-2.5-flare";
const textOnlyModel = "recraft/recraft-v4.1-flash";

/** Runs `work` in an Eve session whose latest message chose `model` for concept images. */
function withImageModel<T>(model: string, work: () => Promise<T>): Promise<T> {
  return contextStorage.run(new ContextContainer(), () => {
    const message = eveMessageBody("gpt-6-luna", "Make a concept", [], {
      roles: rolesContext({ ...defaultRoles, images: { model } }),
    }).message[0]!;
    if (message.type !== "text") throw new Error("Missing text");
    rememberAgentRoles(message.text);
    return work();
  });
}

test("a generated image is the one returned, even if another lands while it generates", async (t) => {
  const previousDirectory = process.env.CATKIT_DATA_DIR;
  const previousKey = process.env.OPENROUTER_API_KEY;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-generation-test-"));
  process.env.CATKIT_DATA_DIR = directory;
  process.env.OPENROUTER_API_KEY = "sk-or-v1-test-not-a-real-key";
  t.after(() => {
    if (previousDirectory === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previousDirectory;
    if (previousKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = previousKey;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const pack = createPack("Parallel images");
  t.mock.method(globalThis, "fetch", async (url: string | URL) => {
    if (String(url).endsWith("images/models"))
      return Response.json({
        data: [
          {
            id: defaultImageModel,
            name: defaultImageModel,
            architecture: { input_modalities: ["text", "image"] },
            supported_parameters: {},
          },
        ],
      });
    addReference(pack.id, "Another conversation's image", pixel, "image/png");
    return Response.json({ data: [{ b64_json: pixel, media_type: "image/png" }] });
  });
  const result = (await withImageModel(defaultImageModel, () =>
    Promise.resolve(
      generateReference.execute!(
        {
          packId: pack.id,
          modelId: null,
          name: "Mine",
          prompt: "A lantern.",
          referenceIds: [],
          capturePaths: [],
          modelImages: [],
        },
        { abortSignal: new AbortController().signal } as never,
      ),
    ),
  )) as { referenceId: string; name: string };
  assert.equal(result.name, "Mine");
  const saved = getPack(pack.id).references;
  assert.equal(saved.find((item) => item.id === result.referenceId)?.name, "Mine");
  assert.equal(
    saved.find((item) => item.name !== "Mine")?.note,
    "",
    "the other image is untouched",
  );
});

test("image generation references and vision output", async (t) => {
  const previousDirectory = process.env.CATKIT_DATA_DIR;
  const previousKey = process.env.OPENROUTER_API_KEY;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-generation-test-"));
  process.env.CATKIT_DATA_DIR = directory;
  process.env.OPENROUTER_API_KEY = "sk-or-v1-test-not-a-real-key";
  const requests: Array<Record<string, unknown>> = [];
  let acceptsImages = true;
  let referenceMax: number | undefined = 16;
  let generationMode = "success";
  t.mock.method(globalThis, "fetch", async (url: string | URL, options?: RequestInit) => {
    if (String(url).endsWith("images/models")) {
      return Response.json({
        data: [
          ...[defaultImageModel, providerModel].map((id) => ({
            id,
            name: id,
            architecture: { input_modalities: acceptsImages ? ["text", "image"] : ["text"] },
            supported_parameters:
              referenceMax === undefined
                ? {}
                : {
                    input_references: { type: "range", min: 0, max: referenceMax },
                  },
          })),
          {
            id: textOnlyModel,
            name: textOnlyModel,
            architecture: { input_modalities: ["text"] },
            supported_parameters: {},
          },
        ],
      });
    }
    assert.equal(String(url), "https://openrouter.ai/api/v1/images");
    assert.equal(options?.method, "POST");
    requests.push(JSON.parse(String(options?.body)));
    if (generationMode === "missing") return Response.json({ data: [] });
    return Response.json({
      data: [
        {
          b64_json: pixel,
          media_type: generationMode === "bad-mime" ? "image/svg+xml" : "image/png",
        },
      ],
      usage: { cost: 0.02 },
    });
  });
  try {
    const pack = createPack("Generation references");
    const reference = addReference(pack.id, "Palette", pixel, "image/png").references[0]!;
    const target = addModel(pack.id, "Stall", "Chunky frame, striped canopy");
    const modelReference = addModelReference(pack.id, target.id, "Shape", pixel, "image/png")
      .models[0]!.references[0]!;
    const capturePath = saveCapture(pack.id, pixel).captures[0]!;
    const other = createPack("Other");
    const otherReference = addReference(other.id, "Unrelated", pixel, "image/png").references[0]!;
    const otherCapture = saveCapture(other.id, pixel).captures[0]!;
    const otherModel = addModel(other.id, "Unrelated model", "");
    const args = {
      packId: pack.id,
      modelId: null,
      name: "Market concept",
      prompt: "Build a market in the style of the attached assets.",
      referenceIds: [reference.id],
      capturePaths: [capturePath],
      modelImages: [],
    };
    const execute = async (
      input: Parameters<NonNullable<typeof generateReference.execute>>[0] = args,
    ) => {
      const result = await generateReference.execute!(input, {
        abortSignal: new AbortController().signal,
      } as never);
      assert.ok("referenceId" in result);
      return result;
    };

    await t.test(
      "sends reference and capture pixels to the Images API and returns generated pixels",
      async () => {
        const result = await execute();
        assert.equal(result.modelId, null);
        assert.deepEqual(requests.at(-1)?.input_references, [
          { type: "image_url", image_url: { url: imageUrl } },
          { type: "image_url", image_url: { url: imageUrl } },
        ]);
        assert.equal(requests.at(-1)?.n, 1);
        // Outside an Eve session, as in the MCP server, no message chose a model.
        assert.equal(requests.at(-1)?.model, defaultImageModel);
        assert.equal(result.model, defaultImageModel);
        const saved = getPack(pack.id).references.find((item) => item.id === result.referenceId)!;
        assert.match(saved.note, new RegExp(reference.id));
        assert.ok(saved.note.includes(capturePath));
        assert.match(saved.note, /for \$0\.02\. Prompt/);
        const output = await generateReference.toModelOutput!(result);
        assert.equal(output.type, "content");
        if (output.type !== "content") throw new Error("Expected image content");
        assert.deepEqual(output.value[1], {
          type: "file",
          data: { type: "data", data: pixel },
          mediaType: "image/png",
        });
      },
    );

    await t.test("accepts model-scoped references and saves to the destination model", async () => {
      const result = await execute({
        ...args,
        modelId: target.id,
        referenceIds: [modelReference.id],
        capturePaths: [],
      });
      assert.equal(result.modelId, target.id);
      assert.ok(
        getPack(pack.id).models[0]!.references.some((item) => item.id === result.referenceId),
      );
      assert.match(String(requests.at(-1)?.prompt), /Chunky frame, striped canopy/);
    });

    await t.test(
      "rejects foreign IDs, capture paths, arbitrary paths, and oversized combined inputs before billing",
      async () => {
        const before = requests.length;
        await assert.rejects(
          execute({ ...args, referenceIds: [otherReference.id] }),
          /Reference not found/,
        );
        await assert.rejects(
          execute({ ...args, capturePaths: [otherCapture] }),
          /Capture not found/,
        );
        await assert.rejects(
          execute({ ...args, capturePaths: ["../../providers.json"] }),
          /Capture not found/,
        );
        await assert.rejects(
          execute({ ...args, capturePaths: ["https://example.com/a.png"] }),
          /Capture not found/,
        );
        await assert.rejects(
          execute({ ...args, referenceIds: Array(4).fill(reference.id) }),
          /at most four/,
        );
        await assert.rejects(execute({ ...args, modelId: otherModel.id }), /Model not found/);
        await assert.rejects(
          execute({ ...args, modelId: "00000000-0000-0000-0000-000000000000" }),
          /Model not found/,
        );
        assert.equal(requests.length, before);
      },
    );

    await t.test("draws with the image model the user's message chose", async () => {
      const result = await withImageModel(providerModel, () => execute());
      assert.equal(requests.at(-1)?.model, providerModel);
      assert.equal(result.model, providerModel);
      const saved = getPack(pack.id).references.find((item) => item.id === result.referenceId)!;
      assert.match(saved.note, /^Generated with openai\/gpt-image-2\.5-flare for/);
      // The agent can't name another model: the input drops one.
      const schema = generateReference.inputSchema as unknown as ZodType<object>;
      assert.equal("model" in schema.parse({ ...args, model: "x/y" }), false);
    });

    await t.test(
      "a chosen model without reference input says so before billing, and still draws from text",
      async () => {
        const before = requests.length;
        await assert.rejects(
          withImageModel(textOnlyModel, () => execute()),
          /recraft-v4\.1-flash does not accept reference images[\s\S]*pick a model that accepts reference images/,
        );
        assert.equal(requests.length, before);
        await withImageModel(textOnlyModel, () =>
          execute({ ...args, referenceIds: [], capturePaths: [] }),
        );
        assert.equal(requests.at(-1)?.model, textOnlyModel);
        assert.equal(requests.at(-1)?.input_references, undefined);
      },
    );

    await t.test(
      "checks image capability and provider reference limit before billing",
      async () => {
        const before = requests.length;
        acceptsImages = false;
        await assert.rejects(execute(), /does not accept reference images/);
        acceptsImages = true;
        referenceMax = 1;
        await assert.rejects(execute(), /at most 1 reference/);
        referenceMax = undefined;
        await assert.rejects(execute(), /does not accept reference images/);
        referenceMax = 16;
        assert.equal(requests.length, before);
      },
    );

    await t.test(
      "renders the selected GLB at requested view and sends its pixels with revision provenance",
      async () => {
        const glb = fs.readFileSync(new URL("../fixtures/lantern.glb", import.meta.url));
        addRevision(pack.id, target.id, glb, "sample", "Style fixture");
        const current = getPack(pack.id);
        const signal = new AbortController().signal;
        const input = generationReferencesSchema.parse({
          modelImages: [{ modelId: target.id, view: "front" }],
        });
        let renders = 0;
        const rendered = await resolveGenerationReferences(
          current,
          input,
          args.prompt,
          signal,
          async (options) => {
            renders++;
            assert.deepEqual(options.model, glb);
            assert.equal(options.view, "front");
            assert.equal(options.userPrompt, args.prompt);
            assert.equal(options.abortSignal, signal);
            return { report: {} as never, previewBase64: pixel };
          },
        );
        assert.equal(renders, 1);
        assert.deepEqual(rendered.inputs, [{ type: "image_url", image_url: { url: imageUrl } }]);
        assert.equal(rendered.sources[0]?.revisionId, current.models[0]!.selectedRevisionId);
        assert.equal(rendered.sources[0]?.view, "front");
        assert.equal(
          generationReferencesSchema.parse({ modelImages: [{ modelId: target.id }] }).modelImages[0]
            ?.view,
          "perspective",
        );
      },
    );

    await t.test(
      "validates all model sources before rendering and honors cancellation",
      async () => {
        const planned = addModel(pack.id, "Planned", "");
        const current = getPack(pack.id);
        let renders = 0;
        const render = async () => {
          renders++;
          return { report: {} as never, previewBase64: pixel };
        };
        for (const [id, error] of [
          [otherModel.id, /Model not found/],
          [planned.id, /selected GLB/],
        ] as const) {
          await assert.rejects(
            resolveGenerationReferences(
              current,
              generationReferencesSchema.parse({
                modelImages: [{ modelId: target.id }, { modelId: id }],
              }),
              args.prompt,
              undefined,
              render,
            ),
            error,
          );
        }
        const controller = new AbortController();
        controller.abort(new Error("Cancelled by user"));
        await assert.rejects(
          resolveGenerationReferences(
            current,
            generationReferencesSchema.parse({ modelImages: [{ modelId: target.id }] }),
            args.prompt,
            controller.signal,
            render,
          ),
          /Cancelled by user/,
        );
        assert.equal(renders, 0);
      },
    );

    await t.test("provider failures do not save phantom references", async () => {
      const before = getPack(pack.id).references.length;
      generationMode = "missing";
      await assert.rejects(execute(), /did not return an image/);
      generationMode = "bad-mime";
      await assert.rejects(execute(), /Unsupported image format/);
      assert.equal(getPack(pack.id).references.length, before);
    });
  } finally {
    if (previousDirectory === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previousDirectory;
    if (previousKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = previousKey;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

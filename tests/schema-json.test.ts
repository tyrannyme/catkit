import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { arrangementSchema } from "../agent/tools/arrange_playground.ts";
import { objectSchema } from "../agent/lib/tool-schema.ts";
import { sceneLightSchema } from "../src/shared/scene-lights.ts";
import { uuid, vector2, vector3 } from "../src/shared/schema-json.ts";

const id = "00000000-0000-4000-8000-000000000001";
const jsonOf = (schema: z.ZodType) => objectSchema(z.toJSONSchema(schema, { io: "input" }));

test("a UUID and a vector send short JSON Schema and still validate in full", () => {
  const schema = z.object({
    id: uuid(),
    at: vector3().optional().describe("Where."),
    center: vector2(z.number().min(-1).max(1)),
  });
  assert.deepEqual(jsonOf(schema).properties, {
    id: { type: "string", format: "uuid" },
    at: {
      description: "Where.",
      type: "array",
      items: { type: "number" },
      minItems: 3,
      maxItems: 3,
    },
    center: {
      type: "array",
      items: { type: "number", minimum: -1, maximum: 1 },
      minItems: 2,
      maxItems: 2,
    },
  });
  assert.equal(schema.safeParse({ id, at: [0, 1, 2], center: [0, 1] }).success, true);
  for (const wrong of [
    { id: "00000000-0000-0000-0000-00000000000g", center: [0, 0] },
    { id, at: [0, 1], center: [0, 0] },
    { id, at: [0, 1, Infinity], center: [0, 0] },
    { id, center: [0, 2] },
  ])
    assert.equal(schema.safeParse(wrong).success, false, JSON.stringify(wrong));
});

test("describing the short schema itself falls back to zod's full one rather than failing", () => {
  const json = jsonOf(z.object({ id: uuid().describe("An object.") }));
  assert.equal(json.properties.id.description, "An object.");
  assert.equal(json.properties.id.format, "uuid");
});

test("arrange_playground's model-facing schema is short, and it validates as before", () => {
  const json = JSON.stringify(jsonOf(arrangementSchema));
  assert.doesNotMatch(json, /prefixItems|\[1-8\]/);
  const lights = jsonOf(arrangementSchema).properties.lights.anyOf[0].items;
  assert.deepEqual(lights.properties.type, { type: "string", enum: ["point", "spot"] });
  assert.ok(lights.properties.target && !lights.required.includes("target"));

  const packId = id;
  const light = {
    id,
    name: "Lantern",
    position: [0, 1, 0],
    color: "#ffba70",
    intensity: 12,
    distance: 6,
    decay: 2,
    castShadow: false,
  };
  const valid = [
    { packId, additions: [{ modelId: id, position: [0, 0, 0], colors: { Wood: "#aa2222" } }] },
    { packId, updates: [{ objectId: id, colors: { Wood: { color: "#aa2222" }, Iron: null } }] },
    { packId, lights: [{ ...light, type: "point" }] },
    {
      packId,
      lights: [{ ...light, type: "spot", target: [0, 0, 0], angle: 0.5, penumbra: 0.2 }],
    },
  ];
  const invalid = [
    { packId, additions: [{ modelId: "barrel", position: [0, 0, 0] }] },
    { packId, additions: [{ modelId: id, position: [0, 0] }] },
    { packId, updates: [{ objectId: id, colors: { Wood: "red" } }] },
    { packId, updates: [{ objectId: id, colors: { Wood: { shadow: "#000000" } } }] },
    { packId, lights: [{ ...light, type: "spot" }] },
    { packId, lights: [{ ...light, type: "point", position: [0, 200, 0] }] },
    { packId, terrain: { shape: "disc", width: 4, depth: 4, thickness: 0.2, center: [0, 0, 0] } },
  ];
  for (const input of valid)
    assert.equal(arrangementSchema.safeParse(input).success, true, JSON.stringify(input));
  for (const input of invalid)
    assert.equal(arrangementSchema.safeParse(input).success, false, JSON.stringify(input));
});

// How Eve's harness sends a tool's input schema and checks a call against it.
const { toModelSchema } = await import(new URL("tools/schema.js", import.meta.resolve("eve")).href);

test("arrange_playground's schema, as Eve sends it, agrees with zod", async () => {
  const sent = toModelSchema(arrangementSchema, "input");
  const json = await sent.jsonSchema;
  const packId = id;

  // Eve closes every object schema, so an object colour must be spelled out to be usable.
  const slot = json.properties.updates.items.properties.colors.additionalProperties;
  const tones = slot.anyOf.find((branch: { type: string }) => branch.type === "object");
  assert.deepEqual(Object.keys(tones.properties), ["color", "shadow", "highlight"]);
  assert.deepEqual(tones.required, ["color"]);
  assert.ok(slot.anyOf.some((branch: { pattern?: string }) => branch.pattern));
  const tinted = { Wood: { color: "#aa2222", shadow: "#551111" }, Iron: "#333333", Rope: null };
  for (const input of [
    { packId, updates: [{ objectId: id, colors: tinted }] },
    {
      packId,
      arrays: [
        { modelId: id, shape: "row", position: [0, 0, 0], count: 3, spacing: 1, colors: tinted },
      ],
    },
  ])
    assert.equal((await sent.validate(input)).success, true, JSON.stringify(input));

  // A point light carrying a spot's fields, as when a spot is turned into a point light.
  const light = {
    id,
    name: "Lantern",
    position: [0, 1, 0],
    color: "#ffba70",
    intensity: 12,
    distance: 6,
    decay: 2,
    castShadow: false,
  };
  const turned = { ...light, type: "point", target: [0, 0, 0], angle: 0.5, penumbra: 0.2 };
  const parsed = await sent.validate({ packId, lights: [turned] });
  assert.equal(parsed.success, true);
  assert.deepEqual(parsed.value.lights, [{ ...light, type: "point" }]);
  // A stored scene's light stays strict.
  assert.equal(sceneLightSchema.safeParse(turned).success, false);

  // Nobody makes an ID up: a new item comes without one and is given one.
  for (const field of [
    json.properties.lights.anyOf[0].items.properties.id,
    json.properties.particles.anyOf[0].items.properties.id,
  ])
    assert.equal(field.description, "Leave out for a new one.");
  const { id: _id, ...unnamed } = light;
  const added = await sent.validate({ packId, lights: [{ ...unnamed, type: "point" }] });
  assert.match(added.value.lights[0].id, /^[0-9a-f-]{36}$/);
});

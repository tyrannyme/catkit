import assert from "node:assert/strict";
import { test } from "node:test";
import type { z } from "zod";
import { dropped } from "../engine/engine.ts";
import { operations as definitions } from "../engine/operations.ts";
import { operationHelp, takesJson } from "./help.ts";
import { shapeOf } from "./shape.ts";
import { loadOperations } from "./install.ts";
import { shellWording } from "./wording.ts";

const operations = await loadOperations();
const wording = shellWording(operations);
const helpFor = (name: string) =>
  operationHelp(
    operations.find((operation) => operation.name === name)!,
    wording,
  );

/** An input with an ID where it names an item, as the engine fills them in. */
function withIds(schema: z.ZodType, input: Record<string, unknown>): Record<string, unknown> {
  const filled = structuredClone(input);
  for (const issue of schema.safeParse(filled).error?.issues ?? []) {
    if ((issue as { format?: string }).format !== "uuid") continue;
    const last = issue.path.at(-1)!;
    const owner = issue.path
      .slice(0, -1)
      .reduce((value: any, key) => value[key], filled as any) as Record<PropertyKey, unknown>;
    owner[last] = crypto.randomUUID();
  }
  return filled;
}

test("each flag that takes JSON shows its shape and an example that works", () => {
  for (const { name, inputSchema, examples = {} } of operations) {
    const json = Object.entries(inputSchema.properties ?? {}).filter(([, schema]) =>
      takesJson(schema),
    );
    assert.deepEqual(
      Object.keys(examples).sort(),
      json.map(([field]) => field).sort(),
      `${name}'s examples`,
    );
    const { input } = definitions.find((operation) => operation.name === name)!;
    const { shape } = input as unknown as { shape: Record<string, z.ZodType> };
    for (const [field, value] of Object.entries(examples)) {
      const only = withIds(input, { [field]: value });
      const parsed = shape[field]!.safeParse(only[field]);
      assert.ok(parsed.success, `${name} ${field}: ${parsed.error?.message}`);
      assert.deepEqual(dropped(only[field], parsed.data), [], `${name} ${field}`);
      assert.ok(helpFor(name).includes(` '${JSON.stringify(value)}'`), `${name} ${field}`);
    }
  }
});

test("a shape shows every field, down to the numbers in a list", () => {
  assert.equal(
    shapeOf({
      type: "array",
      items: {
        type: "object",
        required: ["name"],
        properties: {
          name: { type: "string" },
          at: { type: "array", minItems: 3, maxItems: 3, items: { type: "number" } },
          kind: { enum: ["row", "ring"] },
          colors: { type: "object", additionalProperties: { type: "string" } },
        },
      },
    }),
    '[{ name: string, at?: [number, number, number], kind?: "row"|"ring", colors?: { [name]: string } }, ...]',
  );
  assert.match(helpFor("set_playground_camera"), /--position X Y Z/);
  assert.match(helpFor("blender_create_model"), /--no-preview +Skips the picture/);
});

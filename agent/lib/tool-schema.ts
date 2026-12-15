import type { LanguageModelMiddleware } from "ai";

/**
 * Zod emits the draft-07 tuple form `items: [...]` for `z.tuple`. Anthropic only
 * accepts draft 2020-12 schemas, and some OpenCode Go upstreams (MiMo) reject the
 * whole request. Describe each tuple as an array of its item schemas with the same
 * fixed length instead.
 */
export function withoutTupleItems(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(withoutTupleItems);
  if (!schema || typeof schema !== "object") return schema;
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) result[key] = withoutTupleItems(value);
  if (Array.isArray(result.items)) {
    const unique = [...new Map(result.items.map((item) => [JSON.stringify(item), item])).values()];
    result.items = unique.length === 1 ? unique[0] : { anyOf: unique };
    delete result.additionalItems;
  }
  return result;
}

type JsonSchema = Record<string, any>;

/**
 * Tool inputs must be a single object schema. Merge a union of objects, such as
 * manage_playground_scene's actions, into one; zod still validates each call exactly.
 */
export function objectSchema(schema: JsonSchema): JsonSchema {
  const branches: JsonSchema[] | undefined = schema.oneOf ?? schema.anyOf;
  if (schema.type === "object" || !branches) return schema;
  const properties: Record<string, JsonSchema> = {};
  for (const branch of branches)
    for (const [key, property] of Object.entries<JsonSchema>(branch.properties ?? {})) {
      const known = properties[key];
      if (!known) properties[key] = property;
      else if ("const" in property)
        properties[key] = {
          type: property.type,
          enum: [...(known.enum ?? [known.const]), property.const],
        };
    }
  const required = branches
    .map((branch): string[] => branch.required ?? [])
    .reduce((shared, keys) => shared.filter((key) => keys.includes(key)));
  return { $schema: schema.$schema, type: "object", properties, required };
}

/** Rewrites tool schemas into the subset Anthropic and OpenCode Go upstreams accept. */
export const portableToolSchemas: LanguageModelMiddleware = {
  transformParams: async ({ params }) => ({
    ...params,
    ...(params.tools && {
      tools: params.tools.map((tool) =>
        tool.type === "function"
          ? {
              ...tool,
              inputSchema: objectSchema(
                withoutTupleItems(tool.inputSchema) as JsonSchema,
              ) as typeof tool.inputSchema,
            }
          : tool,
      ),
    }),
  }),
};

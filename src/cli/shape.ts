import type { JsonSchema } from "../engine/protocol.ts";

/** How many items a short list of a fixed length holds, such as a position's three numbers. */
export const size = ({ minItems, maxItems }: JsonSchema) =>
  minItems === maxItems && typeof minItems === "number" && minItems <= 4 ? minItems : undefined;

/** A number's limits, such as `5 to 90`, or nothing for one without any. */
export function limits(schema: JsonSchema): string {
  const { minimum, maximum, exclusiveMinimum, exclusiveMaximum } = schema as Record<
    string,
    number | undefined
  >;
  const short = (limit?: number) => (limit === undefined ? undefined : +limit.toFixed(3));
  const low = short(minimum ?? exclusiveMinimum);
  const high = short(maximum ?? exclusiveMaximum);
  if (low !== undefined && high !== undefined) return `${low} to ${high}`;
  if (low !== undefined) return minimum === undefined ? `over ${low}` : `${low} or more`;
  if (high !== undefined) return maximum === undefined ? `under ${high}` : `${high} or less`;
  return "";
}

type Say = (text: string) => string;

/** A description short enough to stand beside its field, such as a unit. */
const aside = ({ description }: JsonSchema, say: Say) =>
  description && description.length <= 90 ? ` (${say(description).replace(/\.$/, "")})` : "";

/** A value's fields by name alone, for one too big to show: `{ skyTopColor, sunAzimuth }`. */
export function fieldsOf(schema: JsonSchema): string {
  if (schema.anyOf) return [...new Set(schema.anyOf.map(fieldsOf))].join("|");
  if (schema.type === "array") return `[${fieldsOf(schema.items ?? {})}, ...]`;
  return schema.properties ? `{ ${Object.keys(schema.properties).join(", ")} }` : shapeOf(schema);
}

/**
 * What a JSON value looks like, all the way down, with limits and short descriptions:
 * `{ name: string, sunAzimuth?: number -180 to 180 (Degrees around Y) }`.
 */
export function shapeOf(schema: JsonSchema, say: Say = String): string {
  if (schema.enum) return schema.enum.map((item) => JSON.stringify(item)).join("|");
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (schema.anyOf) return [...new Set(schema.anyOf.map((item) => shapeOf(item, say)))].join("|");
  if (Array.isArray(schema.type))
    return schema.type.map((type) => shapeOf({ ...schema, type }, say)).join("|");
  if (schema.type === "array") {
    const item = shapeOf(schema.items ?? {}, say);
    const length = size(schema);
    if (length) return `[${Array.from({ length }, () => item).join(", ")}]`;
    return `[${item}, ...]`;
  }
  if (schema.type === "integer" || schema.type === "number")
    return [schema.type === "integer" ? "whole number" : "number", limits(schema)]
      .filter(Boolean)
      .join(" ");
  if (schema.type !== "object") return String(schema.type ?? "value");
  const { properties, additionalProperties } = schema;
  if (!properties)
    return additionalProperties && typeof additionalProperties === "object"
      ? `{ [name]: ${shapeOf(additionalProperties as JsonSchema, say)} }`
      : "{ ... }";
  const required = new Set(schema.required);
  const fields = Object.entries(properties).map(
    ([name, field]) =>
      `${name}${required.has(name) ? "" : "?"}: ${shapeOf(field, say)}${aside(field, say)}`,
  );
  return `{ ${fields.join(", ")} }`;
}

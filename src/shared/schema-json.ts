import { z } from "zod";

/**
 * A tool's input schema reaches the model as JSON Schema on every step, and zod
 * spells some of it out at length: a UUID as a 170-character pattern, a tuple as
 * one schema per item. `sentAs` gives the JSON Schema to send for `schema` while zod
 * still validates with the schema itself, so only what the model reads changes.
 *
 * Describe a wrapper (`uuid.optional().describe(...)`): `.describe()` on the schema
 * itself makes a copy that zod converts in full again.
 */
export function sentAs<T extends z.ZodType>(schema: T, json: Record<string, unknown>): T {
  schema._zod.processJSONSchema = (_context, out) => Object.assign(out, structuredClone(json));
  return schema;
}

/**
 * The UUID of something that exists, sent as `format: "uuid"` without zod's pattern.
 */
export const uuid = () => sentAs(z.string().uuid(), { type: "string", format: "uuid" });

/**
 * The ID of an item that is sent whole, such as a light: made up here when it comes
 * without one, so that nobody has to invent a UUID. Sending an item's own ID keeps it.
 */
export const itemId = () =>
  sentAs(
    z
      .string()
      .uuid()
      .default(() => crypto.randomUUID()),
    { type: "string", format: "uuid", description: "Leave out for a new one." },
  );

/** A tuple of `length` of `item`, sent as an array of that length rather than one schema per item. */
function repeated(item: z.ZodNumber, length: number) {
  const { $schema: _, ...items } = z.toJSONSchema(item);
  return { type: "array", items, minItems: length, maxItems: length };
}

/** An [X, Y, Z] triple of `item`. */
export const vector3 = (item: z.ZodNumber = z.number().finite()) =>
  sentAs(z.tuple([item, item, item]), repeated(item, 3));

/** A pair of `item`, such as [X, Z]. */
export const vector2 = (item: z.ZodNumber = z.number().finite()) =>
  sentAs(z.tuple([item, item]), repeated(item, 2));

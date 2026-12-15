/** What Eve hands a `delivery.consumed` hook for a message with this text. */
export const consumed = (text: string) => ({
  type: "delivery.consumed" as const,
  data: { deliveryId: "delivery_0", turnId: "turn_0", parts: [{ kind: "text" as const, text }] },
});

const { dynamicEvaluate } = await import(
  new URL("dynamic/definition.js", import.meta.resolve("eve")).href
);

/** The value an Eve `defineDynamic` resolves to for this context. */
export function resolveDynamic<T>(
  sentinel: unknown,
  ctx: Record<string, unknown> = { session: { id: "wrun_test" } },
): T {
  return dynamicEvaluate(sentinel)(ctx) as T;
}

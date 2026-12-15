import { test } from "node:test";
import { postToWindow } from "../agent/lib/playground.ts";
import { runInvocation, type Invocation } from "../src/engine/context.ts";

const window = { origin: "http://127.0.0.1:4218", token: "test-token" };
const invocation = {
  playground: (input, signal) => postToWindow(input, window, signal),
} as Partial<Invocation> as Invocation;

/** A test whose tools run as in the engine, with their playground commands going to a studio window. */
export const studioTest = (name: string, run: () => void | Promise<void>) =>
  test(name, () => runInvocation(invocation, run));

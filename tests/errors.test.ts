import assert from "node:assert/strict";
import { test } from "node:test";
import { CatkitError, errorInfo } from "../src/shared/errors.ts";

test("an error keeps its code and advice between the command's bundle and the engine's", async () => {
  // Each bundle has its own copy of the class, as a second import of the file does.
  const other = (await import(
    new URL("../src/shared/errors.ts?engine", import.meta.url).href
  )) as typeof import("../src/shared/errors.ts");
  assert.notEqual(other.CatkitError, CatkitError);
  class Damaged extends other.CatkitError {
    override name = "Damaged";
  }
  const wrapped = new Error("Could not open it.", {
    cause: new Damaged("damaged", "It is damaged.", "Restore it."),
  });
  assert.deepEqual(errorInfo(wrapped), {
    code: "damaged",
    message: "Could not open it.",
    next: "Restore it.",
  });
});

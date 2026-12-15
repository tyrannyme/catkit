import assert from "node:assert/strict";
import { test } from "node:test";
import { commandWords } from "./command.ts";

test("the app's program runs a command when it is given one, and opens the app otherwise", () => {
  const words = (...given: string[]) => commandWords(["/opt/CatKit/catkit", ...given]);
  assert.deepEqual(words("pack", "list", "--json"), ["pack", "list", "--json"]);
  assert.deepEqual(words("--help"), ["--help"]);
  assert.deepEqual(words("--version"), ["--version"]);
  // How an AppImage starts itself where nothing can be sandboxed.
  assert.deepEqual(words("--no-sandbox", "mcp"), ["mcp"]);
  assert.equal(words("--no-sandbox"), undefined);
  // A desktop entry, an updater, a smoke test and a debugger all open the app.
  assert.equal(words(), undefined);
  for (const flag of ["--updated", "--smoke", "--remote-debugging-port=0"])
    assert.equal(words(flag), undefined);
  // Electron on a checkout.
  assert.equal(commandWords(["electron", ".", "--remote-debugging-port=0"], true), undefined);
  assert.deepEqual(commandWords(["electron", ".", "doctor"], true), ["doctor"]);
});

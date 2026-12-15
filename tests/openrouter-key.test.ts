import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { openRouterKey } from "../agent/lib/openrouter.ts";

test("the OpenRouter key must look like one, from the environment or the saved settings", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catkit-provider-"));
  const previousKey = process.env.OPENROUTER_API_KEY;
  const previousData = process.env.CATKIT_DATA_DIR;
  try {
    process.env.CATKIT_DATA_DIR = path.join(directory, "packs-data");
    process.env.OPENROUTER_API_KEY = "encrypted(value)";
    fs.writeFileSync(
      path.join(directory, "providers.json"),
      JSON.stringify({
        openrouterKey: "encrypted(value)",
      }),
    );
    assert.throws(() => openRouterKey(), /OPENROUTER_API_KEY/);
    process.env.OPENROUTER_API_KEY = "sk-or-v1-resolved-test-value";
    assert.equal(openRouterKey(), "sk-or-v1-resolved-test-value");
    delete process.env.OPENROUTER_API_KEY;
    fs.writeFileSync(
      path.join(directory, "providers.json"),
      JSON.stringify({
        openrouterKey: "sk-or-v1-saved-test-value",
      }),
    );
    assert.equal(openRouterKey(), "sk-or-v1-saved-test-value");
  } finally {
    if (previousKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = previousKey;
    if (previousData === undefined) delete process.env.CATKIT_DATA_DIR;
    else process.env.CATKIT_DATA_DIR = previousData;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

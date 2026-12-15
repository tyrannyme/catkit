import assert from "node:assert/strict";
import { test } from "node:test";
import { servePage } from "../src/headless/renderer.ts";

test("an unreadable asset costs one request and the page server keeps serving", async (t) => {
  const page = await servePage(import.meta.dirname);
  t.after(() => page.close());
  for (const file of ["missing.js", "packs/missing", "packs/missing/file?path=missing.glb"]) {
    const response = await fetch(page.url + file);
    assert.equal(response.status, 404);
  }
  assert.equal((await fetch(page.url + "headless-server.test.ts")).status, 200);
});

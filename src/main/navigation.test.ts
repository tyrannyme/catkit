import assert from "node:assert/strict";
import test from "node:test";
import { staysInApp } from "./navigation.ts";

const page = "file:///opt/CatKit/resources/app.asar/.vite/renderer/main_window/index.html";

test("a packaged window only navigates to its own page", () => {
  assert.equal(staysInApp(`${page}#scene`, page), true);
  assert.equal(staysInApp("file:///home/robin/Downloads/concept.png", page), false);
  assert.equal(staysInApp("file:///tmp/page.html", page), false);
  assert.equal(staysInApp("https://example.com/", page), false);
});

test("a development window stays on the renderer's server", () => {
  const dev = "http://localhost:5173/";
  assert.equal(staysInApp("http://localhost:5173/main_window", dev), true);
  assert.equal(staysInApp("https://example.com/", dev), false);
  assert.equal(staysInApp("file:///tmp/page.html", dev), false);
});

test("a window with no page yet goes nowhere", () => {
  assert.equal(staysInApp("file:///tmp/page.html", ""), false);
});

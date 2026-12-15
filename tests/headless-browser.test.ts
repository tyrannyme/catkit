import assert from "node:assert/strict";
import test from "node:test";
import { graphicsFlags } from "../src/headless/browser.ts";
import { findBrowsers } from "../src/headless/find-browser.ts";
import { drawsInSoftware } from "../src/renderer/viewport-renderer.ts";

/** A machine with only these files on it. */
function machine(
  platform: NodeJS.Platform,
  files: string[],
  env: Record<string, string | undefined> = {},
) {
  const separator = platform === "win32" ? "\\" : "/";
  return {
    platform,
    env,
    home: platform === "win32" ? "C:\\Users\\someone" : "/home/user",
    exists: (file: string) => files.includes(file),
    list: (folder: string) => [
      ...new Set(
        files
          .filter((file) => file.startsWith(folder + separator))
          .map((file) => file.slice(folder.length + 1).split(separator)[0]!),
      ),
    ],
  };
}

const playwright = (build: number) =>
  `/home/user/.cache/ms-playwright/chromium_headless_shell-${build}/chrome-headless-shell-linux64/chrome-headless-shell`;

test("an installed browser comes before one another tool downloaded", () => {
  const files = ["/usr/bin/chromium", "/usr/bin/google-chrome-stable", playwright(1200)];
  const found = findBrowsers(machine("linux", files, { PATH: "/usr/local/bin:/usr/bin" }));
  assert.deepEqual(found, [
    { source: "Google Chrome", path: "/usr/bin/google-chrome-stable" },
    { source: "Chromium", path: "/usr/bin/chromium" },
    { source: "Playwright", path: playwright(1200) },
  ]);
});

test("the newest headless shell in Playwright's cache serves when nothing is installed", () => {
  const files = [playwright(999), playwright(1200)];
  assert.equal(
    findBrowsers(machine("linux", files, { PATH: "/usr/bin" }))[0]?.path,
    playwright(1200),
  );
});

test("Windows falls back to Edge", () => {
  const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  const env = {
    ProgramFiles: "C:\\Program Files",
    "ProgramFiles(x86)": "C:\\Program Files (x86)",
  };
  assert.deepEqual(findBrowsers(machine("win32", [edge], env)), [
    { source: "Microsoft Edge", path: edge },
  ]);
});

test("CATKIT_BROWSER is the only one tried", () => {
  const files = ["/usr/bin/google-chrome"];
  const env = { PATH: "/usr/bin", CATKIT_BROWSER: "/opt/shell" };
  assert.deepEqual(findBrowsers(machine("linux", files, env)), [
    { source: "CATKIT_BROWSER", path: "/opt/shell" },
  ]);
});

test("a machine with no browser has none to try", () => {
  for (const platform of ["linux", "darwin", "win32"] as const)
    assert.deepEqual(findBrowsers(machine(platform, [], { PATH: "/usr/bin" })), []);
});

test("only Linux is told to use Vulkan, and software rendering is asked for in every part", () => {
  assert.ok(graphicsFlags("gpu", "linux").includes("--use-angle=vulkan"));
  for (const platform of ["win32", "darwin"] as const)
    assert.deepEqual(graphicsFlags("gpu", platform), ["--enable-unsafe-webgpu"]);
  for (const flag of ["--use-angle=swiftshader", "--use-vulkan=swiftshader"])
    assert.ok(graphicsFlags("software", "linux").includes(flag));
});

test("a renderer without a GPU is recognized on both backends", () => {
  const webgpu = (info: object) =>
    drawsInSoftware({ backend: { device: { adapterInfo: info } } } as never);
  assert.equal(webgpu({ architecture: "lovelace", description: "" }), false);
  assert.equal(webgpu({ architecture: "swiftshader", description: "" }), true);
  assert.equal(webgpu({ architecture: "", description: "", isFallbackAdapter: true }), true);
  const webgl = (name: string) =>
    drawsInSoftware({
      backend: {
        gl: { getExtension: () => ({ UNMASKED_RENDERER_WEBGL: 1 }), getParameter: () => name },
      },
    } as never);
  assert.equal(webgl("ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)))"), true);
  assert.equal(webgl("ANGLE (NVIDIA, Vulkan 1.4)"), false);
});

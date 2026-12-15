#!/usr/bin/env node
// A checkout that hasn't been built runs its sources.
import fs from "node:fs";

const built = new URL("../cli/catkit.mjs", import.meta.url);
await import(
  fs.existsSync(built) ? built.href : new URL("../src/cli/main.ts", import.meta.url).href
);

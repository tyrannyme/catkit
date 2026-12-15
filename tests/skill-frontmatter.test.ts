import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

const skills = new URL("../agent/skills/", import.meta.url);

// Eve refuses to load the agent when one skill's frontmatter is invalid YAML, such as
// an unquoted description containing ": ", and only says so when the agent starts.
test("every skill's frontmatter is valid YAML with a name and a description", () => {
  const names = fs
    .readdirSync(skills)
    .filter((name) => fs.existsSync(new URL(`${name}/SKILL.md`, skills)));
  assert.ok(names.length > 0);
  for (const name of names) {
    const file = new URL(`${name}/SKILL.md`, skills);
    const header = /^---\n([\s\S]*?)\n---/.exec(fs.readFileSync(file, "utf8"))?.[1];
    assert.ok(header, `${name}: no frontmatter`);
    const meta = parse(header) as { name?: unknown; description?: unknown };
    assert.equal(meta.name, name, `${name}: name`);
    assert.equal(typeof meta.description, "string", `${name}: description`);
  }
});

// Fails on any package.json dependency that is not pinned to an exact version.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const EXACT = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;
const SECTIONS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
  "overrides",
  "resolutions",
];

function isExact(spec) {
  if (/^(workspace|link|file):/.test(spec)) return true;
  return EXACT.test(spec.replace(/^npm:.+@(?=[^@]+$)/, ""));
}

function* entries(section, path) {
  for (const [name, spec] of Object.entries(section ?? {})) {
    if (Object(spec) === spec) yield* entries(spec, `${path}.${name}`);
    else yield [`${path}.${name}`, spec];
  }
}

const files = execFileSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
  { encoding: "utf8" },
)
  .split("\0")
  .filter((file) => /(^|\/)package\.json$/.test(file));

const failures = [];
for (const file of files) {
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  for (const [path, section] of [
    ...SECTIONS.map((name) => [name, manifest[name]]),
    ["pnpm.overrides", manifest.pnpm?.overrides],
  ]) {
    for (const [key, spec] of entries(section, path)) {
      if (!isExact(spec)) failures.push(`${file}: ${key} = ${JSON.stringify(spec)}`);
    }
  }
}

if (failures.length > 0) {
  console.error(`Ranged versions found. Pin each to the exact version in pnpm-lock.yaml:\n`);
  console.error(failures.map((line) => `  ${line}`).join("\n"));
  process.exit(1);
}
console.log(`Checked ${files.length} package.json file(s): all versions are exact.`);

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { heldLibrary, runningEngine, type Place } from "../engine/client.ts";
import { libraryFolder, notWritable } from "../engine/library.ts";
import type { JsonSchema, OperationInfo } from "../engine/protocol.ts";
import { CatkitError, errorInfo } from "../shared/errors.ts";
import { nearest } from "../shared/nearest.ts";
import { runningAppImage } from "../main/app-image.ts";
import { checkLibrary } from "../main/library-format.ts";
import { commandProgram, install, loadEngine } from "./install.ts";
import { fieldsOf, shapeOf } from "./shape.ts";

/** What the command and the relay answer themselves, with no engine running. */
export interface LocalOperation extends OperationInfo {
  run(input: Record<string, unknown>, place: Place): unknown;
}

const annotations = { readOnlyHint: true, openWorldHint: false };
const text = (description: string) => ({ type: "string", description });

const folders = () => {
  const { root } = install();
  return { guide: path.join(root, "guide"), skills: path.join(root, "agent", "skills") };
};
const firstLine = (file: string) =>
  fs.readFileSync(file, "utf8").split("\n", 1)[0]!.replace(/^#\s*/, "");

/** The words of a page's section titles, for the search. */
const sectionsOf = (file: string) =>
  (fs.readFileSync(file, "utf8").match(/^##+ .+$/gm) ?? []).join(" ");

/** Guide pages, then skills, each with what it is about. */
function topics(): { name: string; about: string; file: string }[] {
  const { guide, skills } = folders();
  const pages = fs
    .readdirSync(guide)
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => {
      const file = path.join(guide, name);
      // The title without the topic it starts with, which the list says already.
      return { name: path.parse(name).name, about: firstLine(file).replace(/^.*?: /, ""), file };
    });
  const loaded = fs
    .readdirSync(skills, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => {
      const file = path.join(skills, name, "SKILL.md");
      const about = /^description:\s*(.+)$/m.exec(fs.readFileSync(file, "utf8"))?.[1]?.trim() ?? "";
      return { name, about: about.replace(/^["']|["']$/g, ""), file };
    });
  return [...pages, ...loaded];
}

function guide({ topic, file }: { topic?: string; file?: string }): string {
  const all = topics();
  if (!topic) {
    const { guide } = folders();
    const line = ({ name, about }: (typeof all)[number]) =>
      `- ${name}: ${about.length > 160 ? `${about.slice(0, 157)}…` : about}`;
    const pages = all.filter((item) => item.file.startsWith(guide) && item.name !== "start");
    const skills = all.filter((item) => !item.file.startsWith(guide));
    return [
      fs.readFileSync(path.join(guide, "start.md"), "utf8").trim(),
      `## More pages\n\n${pages.map(line).join("\n")}`,
      `## Skills, by kind of work\n\n${skills.map(line).join("\n")}`,
    ].join("\n\n");
  }
  const found = all.find(({ name }) => name === topic);
  if (!found)
    throw new CatkitError(
      "not_found",
      `The guide has no topic ${JSON.stringify(topic)}. Nearest: ${nearest(
        topic,
        all,
        ({ name }) => name,
      )
        .map(({ name }) => name)
        .join(", ")}.`,
    );
  const folder = path.dirname(found.file);
  const target = file ? path.resolve(folder, file) : found.file;
  if (!target.startsWith(folder + path.sep))
    throw new CatkitError("bad_input", "The file must be inside the topic's folder.");
  if (!fs.existsSync(target)) throw new CatkitError("not_found", `${topic} has no file ${file}.`);
  return fs.readFileSync(target, "utf8").trim();
}

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
  next?: string;
}

async function check(name: string, run: () => Promise<string> | string): Promise<Check> {
  try {
    return { name, ok: true, detail: await run() };
  } catch (error) {
    const { message, next } = errorInfo(error);
    return { name, ok: false, detail: message, ...(next && { next }) };
  }
}

/** Looks at what CatKit needs, one line each, and says how to get what is missing. */
export async function doctor({
  library,
  userData,
}: Place): Promise<{ ok: boolean; checks: Check[] }> {
  // Blender and the browser take a second each to start, so they start together.
  const checks = await Promise.all([
    check("CatKit", () => {
      const { version, root } = install();
      return `${version} in ${root}`;
    }),
    check("Node", () => {
      if (Number(process.versions.node.split(".")[0]) < 24)
        throw new CatkitError(
          "missing",
          `This is Node ${process.version}; CatKit needs 24 or newer.`,
        );
      return process.version;
    }),
    check("Library", () => {
      // The library isn't created here: the first call does that, in the nearest folder there is.
      let there = library;
      while (!fs.existsSync(there)) there = path.dirname(there);
      checkLibrary(library);
      const probe = path.join(there, `.catkit-doctor-${process.pid}`);
      try {
        // Permission alone doesn't tell of a full disk.
        fs.writeFileSync(probe, "x".repeat(64 * 1024), { flush: true });
      } catch (error) {
        throw notWritable(library, error);
      } finally {
        fs.rmSync(probe, { force: true });
      }
      return there === library ? library : `${library}, which the first call creates`;
    }),
    check("Settings", async () => {
      (await loadEngine()).checkSettings(userData);
      return userData;
    }),
    check("Engine", async () => {
      const running = await runningEngine(library);
      if (!running) {
        const held = heldLibrary(library);
        if (held) throw held;
        return "Not running; the first call starts it.";
      }
      const { pid, version, jobs, blender } = running.health;
      return `Running as process ${pid}, version ${version}, ${jobs} jobs, Blender ${blender.state}`;
    }),
    check("Blender", async () => {
      const { command, version } = await (await loadEngine()).checkBlender();
      return `${version}, ${command.join(" ")}`;
    }),
    check("Browser", async () => (await loadEngine()).checkRenderer()),
    check("Godot", async () => {
      const use = "prepare_release { godot: true } loads every model in it and measures each one";
      const { godotVersion } = await loadEngine();
      // Nothing else needs it, so doing without isn't a fault.
      return godotVersion().then(
        (version) => `${version}: ${use}.`,
        (error: unknown) => `${errorInfo(error).message} Optional: ${use}.`,
      );
    }),
  ]);
  return { ok: checks.every(({ ok }) => ok), checks };
}

export const guideOperation: LocalOperation = {
  name: "guide",
  summary: "Read how to work with CatKit: start here",
  description:
    "Read how to work with CatKit. Call it first, without a topic: it gives the working rules and lists the other pages and the skills by kind of work.",
  kind: "read",
  inputSchema: {
    type: "object",
    properties: {
      topic: text("A page or skill the guide lists, such as blender or stylized-low-poly."),
      file: text("A file that topic links to, such as references/field-guide.md."),
    },
  },
  annotations,
  listed: true,
  person: false,
  cli: { path: "guide", positional: ["topic", "file"] },
  run: (input) => guide(input),
};

export const doctorOperation: LocalOperation = {
  name: "doctor",
  summary: "Check that CatKit has what it needs: Blender, a browser, and Godot if you use it",
  description:
    "Check what CatKit needs on this machine: Blender to build, a browser to draw scenes and clips, and Godot for the release check in it. Says how to get what is missing.",
  kind: "read",
  inputSchema: { type: "object", properties: {} },
  annotations,
  listed: false,
  person: false,
  cli: { path: "doctor", positional: [] },
  run: (_input, place) => doctor(place),
};

export const openOperation: LocalOperation = {
  name: "open",
  summary: "Open the CatKit app on a pack",
  description: "Bring up the CatKit app on a pack, starting it if it isn't open.",
  kind: "read",
  inputSchema: { type: "object", properties: { packId: text("The pack to show.") } },
  annotations,
  listed: false,
  person: true,
  cli: { path: "open", positional: ["packId"] },
  run: async ({ packId }: { packId?: string }, place) =>
    (await import("./open.ts")).openApp(place, packId),
};

interface Helper {
  /** With its parameters: `catkit_soften(obj, radius, segments=3, angle=40)`. */
  helper: string;
  about: string;
  skill: string;
}

/** Every Blender helper, from the guide page that lists them. */
function helpers(): Helper[] {
  let skill = "";
  return fs
    .readFileSync(path.join(folders().guide, "helpers.md"), "utf8")
    .split("\n")
    .flatMap((line) => {
      skill = /^Skill: `(.+)`/.exec(line)?.[1] ?? skill;
      const [, helper, about] = /^ *- `(.+?\))`: (.+)$/.exec(line) ?? [];
      return helper ? [{ helper, about: about!, skill }] : [];
    });
}

const wordsOf = (query: string) => {
  const words = query.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return words.filter((word) => word !== "catkit");
};

/** The items that hold most of the words, above all in their name, best first. */
function best<T>(items: T[], words: string[], textsOf: (item: T) => [name: string, about: string]) {
  const scored = items.map((item) => {
    const [name, about] = textsOf(item).map((text) => text.toLowerCase()) as [string, string];
    const score = words.reduce(
      (sum, word) => sum + (name.includes(word) ? 3 : about.includes(word) ? 1 : 0),
      0,
    );
    return { item, score };
  });
  return scored
    .filter(({ score }) => !words.length || score)
    .sort((a, b) => b.score - a.score)
    .map(({ item }) => item);
}

/** What the words name besides operations: helpers for scripts, and pages and skills to read. */
export function searchGuide(query: string) {
  const words = wordsOf(query);
  if (!words.length) return { helpers: [], guide: [] };
  const exact = helpers().filter(({ helper }) => helper.split("(")[0] === query.trim());
  const found = exact.length
    ? exact
    : best(helpers(), words, ({ helper, about }) => [helper.split("(")[0]!, about]).slice(0, 5);
  const pages = exact.length
    ? topics().filter(({ name }) => exact.some(({ skill }) => skill === name))
    : best(topics(), words, ({ name, about, file }) => [
        name,
        `${about} ${sectionsOf(file)}`,
      ]).slice(0, 4);
  return {
    helpers: found,
    guide: pages.map(({ name, about }) => ({
      topic: name,
      about: about.length > 160 ? `${about.slice(0, 157)}…` : about,
    })),
  };
}

/** The operations whose name and description hold the words; a helper's name is no operation's. */
export function findOperations(operations: OperationInfo[], query: string): OperationInfo[] {
  if (query.trim().startsWith("catkit_")) return [];
  const words = wordsOf(query);
  return best(operations, words, ({ name, cli, summary, description }) => [
    `${name} ${cli.path} ${summary}`,
    description,
  ]).slice(0, words.length ? 10 : undefined);
}

/** A field whose shape is longer than this is described by its fields' names, and asked for by itself. */
const longShape = 600;

/** An operation as a caller needs it: each field's shape and what it is for, in a line. */
function describe({ name, description, inputSchema, annotations }: OperationInfo) {
  const { properties = {}, required = [] } = inputSchema;
  const line = (field: string, schema: JsonSchema) => {
    const shape = shapeOf(schema);
    const short = shape.length <= longShape;
    const more = short ? "" : `Its shape: find_tools { query: "${name}.${field}" }.`;
    const about = [schema.description, more].filter(Boolean).join(" ");
    const initial = schema.default === undefined ? "" : ` = ${JSON.stringify(schema.default)}`;
    return `${short ? shape : fieldsOf(schema)}${initial}${about && ` — ${about}`}`;
  };
  return {
    name,
    description,
    input: Object.fromEntries(
      Object.entries(properties).map(([field, schema]) => [
        `${field}${required.includes(field) ? "" : "?"}`,
        line(field, schema),
      ]),
    ),
    ...((annotations.openWorldHint || annotations.destructiveHint) && { annotations }),
  };
}

/**
 * Finds operations, helpers and guide pages by words, or describes what exact names mean:
 * one operation or several, or one's field, as `arrange_playground.lights`.
 */
export function findTools(operations: OperationInfo[], query: string) {
  const exact = query.split(/[\s,]+/).flatMap((word): unknown[] => {
    const [name, field] = word.split(".");
    const operation = operations.find((item) => item.name === name);
    if (!operation) return word ? [undefined] : [];
    if (!field) return [describe(operation)];
    const schema = operation.inputSchema.properties?.[field];
    if (!schema) return [undefined];
    return [{ name: word, description: schema.description, input: shapeOf(schema) }];
  });
  if (exact.length && exact.every(Boolean)) return exact.length > 1 ? { tools: exact } : exact[0]!;
  const { helpers, guide } = searchGuide(query);
  return {
    tools: findOperations(operations, query).map(({ name, summary }) => ({ name, summary })),
    ...(helpers.length && { helpers }),
    ...(guide.length && { guide }),
    next: "find_tools with exact names, several at once, gives their input; call_tool runs them. Helpers are for Blender scripts, and guide reads a topic.",
  };
}

interface Program {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

/** A command file can't start by itself on Windows, and without `call` a second quoted path breaks the first. */
const byShell = (file: string): Program =>
  process.platform === "win32"
    ? { command: "cmd", args: ["/d", "/c", "call", file] }
    : { command: file, args: [] };

/**
 * The `catkit` on PATH that leads to this install, by its full path: a client opened from the
 * desktop may have another PATH. Package managers put an update in a new folder and point this
 * at it, and it finds Node each time it runs. Each one is tried, as another CatKit may come first.
 */
function launcher(): Program | undefined {
  const { root } = install();
  for (const entry of new Set((process.env.PATH ?? "").split(path.delimiter))) {
    let folder = entry.replace(/^"(.*)"$/, "$1");
    // Those of `pnpm dlx` and npx go away, and fnm's are a link that lasts as long as its shell.
    if (!path.isAbsolute(folder) || /[\\/](dlx|_npx)[\\/]/.test(folder)) continue;
    const name = process.platform === "win32" ? "catkit.cmd" : "catkit";
    if (!fs.existsSync(path.join(folder, name))) continue;
    if (folder.includes("fnm_multishells")) folder = fs.realpathSync(folder);
    const program = byShell(path.join(folder, name));
    try {
      const said = execFileSync(program.command, [...program.args, "version", "--json"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 10_000,
        windowsHide: true,
      });
      if ((JSON.parse(said) as { root?: string }).root === root) return program;
    } catch {
      // Some other program by that name.
    }
  }
  return undefined;
}

/**
 * What a client runs for this install. It stays in people's files, where no update can correct
 * it, so it names only what later versions keep: `catkit mcp` on PATH, the AppImage itself,
 * which is mounted somewhere else each time, or the installed app's `cli/catkit.mjs`, with the
 * app standing in for Node.
 */
function savedProgram(): Program & { note?: string } {
  const appImage = runningAppImage();
  if (appImage) return { command: appImage, args: [] };
  if (process.versions.electron)
    return {
      command: process.execPath,
      args: [commandProgram],
      env: { ELECTRON_RUN_AS_NODE: "1" },
    };
  const { root } = install();
  return (
    launcher() ?? {
      command: process.execPath,
      args: [path.join(root, "bin", "catkit.mjs")],
      note: `This entry names the CatKit in ${root} and the Node that runs it now. Run setup again if either moves or is replaced. An installed \`catkit\` that is on PATH gets an entry that follows its updates.`,
    }
  );
}

/** A word as the shell takes it that people here most likely use. */
const quoted = (word: string) =>
  /^[\w@%+=:,./\\-]+$/.test(word)
    ? word
    : process.platform === "win32"
      ? `"${word}"`
      : `'${word.replaceAll("'", `'\\''`)}'`;

/** The entry that adds CatKit to an MCP client, or writes it into the client's file here. */
export function setup(client: string, write: boolean, library: string | undefined): unknown {
  const { command, args: before, env, note } = savedProgram();
  const args = [...before, "mcp", ...(library ? ["--library", libraryFolder(library)] : [])];
  const entry = { command, args, ...(env && { env }) };
  const files: Record<string, string> = {
    claude: ".mcp.json",
    cursor: path.join(".cursor", "mcp.json"),
  };
  const commandText = [command, ...args].map(quoted).join(" ");
  if (client === "codex") {
    const toml = `[mcp_servers.catkit]\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}\n${env ? 'env = { ELECTRON_RUN_AS_NODE = "1" }\n' : ""}tool_timeout_sec = 120\n`;
    if (write)
      throw new CatkitError(
        "bad_input",
        "Codex keeps its servers in one file for all projects, so CatKit doesn't write it.",
        `Run: codex mcp add catkit ${env ? "--env ELECTRON_RUN_AS_NODE=1 " : ""}-- ${commandText}`,
      );
    return { file: "~/.codex/config.toml", add: toml, ...(note && { note }) };
  }
  const json = { mcpServers: { catkit: entry } };
  const file = files[client];
  if (!write)
    return {
      ...(client === "claude" && {
        run: `claude mcp add catkit ${env ? "-e ELECTRON_RUN_AS_NODE=1 " : ""}-- ${commandText}`,
      }),
      ...(file && { file }),
      add: json,
      ...(note && { note }),
    };
  if (!file)
    throw new CatkitError(
      "bad_input",
      `CatKit can't write ${JSON.stringify(client)}'s settings.`,
      "Use claude or cursor with --write, or add the entry that the command prints without it.",
    );
  const target = path.resolve(file);
  let others: { mcpServers?: object } = {};
  try {
    if (fs.existsSync(target)) others = JSON.parse(fs.readFileSync(target, "utf8"));
  } catch {
    throw new CatkitError("conflict", `${target} isn't valid JSON, so it was left alone.`);
  }
  const merged = { ...others, mcpServers: { ...others.mcpServers, catkit: entry } };
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${JSON.stringify(merged, null, 2)}\n`);
  return { wrote: target, next: `Restart ${client} in this folder.`, ...(note && { note }) };
}

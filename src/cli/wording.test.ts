import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { testEngine } from "../../tests/fake-worker.ts";
import { operations as definitions } from "../engine/operations.ts";
import { studioOnly } from "../engine/operations/agent-tools.ts";
import type { JsonSchema } from "../engine/protocol.ts";
import { flagFor, parseArguments, typesOf } from "./arguments.ts";
import { operationHelp, ownCommands } from "./help.ts";
import { loadOperations } from "./install.ts";
import { doctorOperation, guideOperation, openOperation } from "./local.ts";
import { shellWording } from "./wording.ts";

const operations = [guideOperation, doctorOperation, ...(await loadOperations())];
const wording = shellWording(operations);
const { say, answer, explain } = wording;
const root = fileURLToPath(new URL("../../", import.meta.url));
const pages = ["guide", "agent/skills"].flatMap((folder) =>
  fs
    .readdirSync(path.join(root, folder), { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".md"))
    .map((name) => ({
      name: `${folder}/${name}`,
      text: fs.readFileSync(path.join(root, folder, name), "utf8"),
    })),
);
const toolNames = new RegExp(
  `(?<![\\w./-])(${operations
    .map(({ name }) => name)
    .filter((name) => name.includes("_"))
    .join("|")}|find_tools|call_tool)(?![\\w-])`,
);

const fences = /^```[\s\S]*?^```$/gm;

/** Every `catkit …` in a text that names no command, or a flag that command doesn't take. */
function wrongCommands(text: string): string[] {
  const own = [...ownCommands, openOperation].map(({ cli }) => cli.path);
  const [code, prose] = [text.match(fences) ?? [], text.replace(fences, "")];
  const found = [
    ...code.flatMap((block) => block.match(/^catkit .+$/gm) ?? []),
    ...(prose.match(/(?<=`)catkit (?:[^`\n]|\n(?!\n))+/g) ?? []),
  ];
  return found.filter((command) => {
    const words = command.split(/\s+/).slice(1);
    if (words[0]!.startsWith("-") || /^[A-Z]/.test(words[0]!)) return false;
    const operation = operations
      .filter(({ cli }) => cli.path.split(" ").every((word, at) => words[at] === word))
      .sort((a, b) => b.cli.path.length - a.cli.path.length)[0];
    if (!operation) return !own.some((path) => words.join(" ").startsWith(path));
    const properties = operation.inputSchema.properties ?? {};
    const takes = Object.keys(properties).map((field) => flagFor(field, properties));
    const common = ["help", "pack", "input", "to", "wait", "no-wait", "as", "library", "images"];
    return (command.match(/(?<= --)[a-z-]+/g) ?? []).some(
      (flag) => ![...takes, ...common].includes(flag.replace(/^no-(?!wait)/, "")),
    );
  });
}

test("a call becomes its command, with its fields as flags and words", () => {
  for (const [text, shell] of [
    ['get_job { jobId: "job-1a2b" }', "catkit job wait job-1a2b"],
    ['`guide { topic: "blender" }`', "`catkit guide blender`"],
    ['`build_models { module: "parts" }`', "`catkit model build-many --module parts`"],
    [
      'review_view { reviewId: "review-1", model: "Barrel", view: "contacts" }',
      "catkit review view review-1 Barrel contacts",
    ],
    ["Change it with blender_refine_model.", "Change it with `catkit model refine`."],
    ["`blender_refine_model { preview: false }`", "`catkit model refine --no-preview`"],
    ["`blender_refine_model` with `rebuild: true`", "`catkit model refine` with `--rebuild`"],
    [
      "`edit_model { modelId, selectedRevisionId }`",
      "`catkit model edit MODEL --selected-revision ID`",
    ],
    [
      "`arrange_playground { environment: { hdri: { path } } }`",
      `\`catkit scene arrange --environment '{"hdri":{"path":"PATH"}}'\``,
    ],
    ['find_tools { query: "review" } describes it.', "`catkit review start --help` describes it."],
    // Words that are also names stay words, and so do settings.
    [
      "Ask for a review of it, and set `review.by`.",
      "Ask for a review of it, and set `review.by`.",
    ],
    ["```python\nplan_models\n```", "```python\nplan_models\n```"],
  ] as const)
    assert.equal(say(text), shell);
});

/** The words a POSIX shell makes of a command. */
const shellWords = (command: string) =>
  [...command.matchAll(/(?:'[^']*'|"[^"]*"|\\.|[^\s'"\\])+/g)].map(([word]) =>
    word.replace(
      /'([^']*)'|"([^"]*)"|\\(.)/g,
      (_, single, double, escaped) => single ?? double ?? escaped,
    ),
  );

test("every call's command gives back the call's input, in whatever order its fields came", () => {
  const value = (field: string, schema: JsonSchema): unknown => {
    const types = typesOf(schema);
    if (schema.enum) return schema.enum[0];
    if (types.includes("string")) return `it's ${field.length} "long"`;
    if (types.includes("array"))
      return [value(field, schema.items ?? {}), value(field, schema.items ?? {})];
    if (types.includes("boolean")) return true;
    if (types.includes("object")) return { [field]: [1, "two"] };
    return 3;
  };
  for (const operation of operations) {
    const properties = Object.entries(operation.inputSchema.properties ?? {});
    const fields = properties
      // The command line has flags of its own for these.
      .filter(([field]) => field !== "waitSeconds" && field !== "timeoutSeconds")
      .map(([field, schema]) => [field, value(field, schema)] as const);
    const optional = fields.filter(([field]) => !operation.inputSchema.required?.includes(field));
    for (const given of [
      fields,
      fields.toReversed(),
      ...optional.map((left) => fields.filter((item) => item !== left)),
    ]) {
      const text = given.map(([field, item]) => `${field}: ${JSON.stringify(item)}`).join(", ");
      const command = say(`${operation.name} { ${text} }`);
      const words = shellWords(command).slice(1 + operation.cli.path.split(" ").length);
      const { input } = parseArguments(words, operation);
      assert.deepEqual(input, Object.fromEntries(given), command);
    }
  }
});

test("pack release --rebuild requests fresh FBX copies and previews", () => {
  const release = operations.find(({ name }) => name === "build_release")!;
  const { input } = parseArguments(["Market", "--rebuild"], release);
  assert.deepEqual(input, { packId: "Market", rebuild: true });
  assert.deepEqual(parseArguments(["Market", "--no-fbx"], release).input, {
    packId: "Market",
    fbx: false,
  });
  const edit = operations.find(({ name }) => name === "update_pack")!;
  assert.deepEqual(parseArguments(["Market", "--no-release-fbx"], edit).input, {
    packId: "Market",
    releaseFbx: false,
  });
});

test("a call's JSON survives the shell's quotes", () => {
  assert.equal(
    say(`submit_review { reviewId: "review-1", verdicts: [{"model":"Baker's cart"}] }`),
    String.raw`catkit review submit review-1 --verdicts '[{"model":"Baker'\''s cart"}]'`,
  );
});

test("in a result, what people wrote stays as they wrote it", () => {
  assert.deepEqual(
    answer({ next: "review_view shows it", code: "plan_models()", notes: [{ text: "get_job" }] }),
    { next: "`catkit review view` shows it", code: "plan_models()", notes: [{ text: "get_job" }] },
  );
  assert.deepEqual(answer({ checks: { notes: ["Rename it with edit_model."] } }), {
    checks: { notes: ["Rename it with `catkit model edit`."] },
  });
});

test("in an explanation, names, paths and what was typed stay as they are", () => {
  for (const [text, data, shell] of [
    [
      'No model "my edit_model chair". Use plan_models.',
      {},
      'No model "my edit_model chair". Use `catkit model plan`.',
    ],
    [
      "There is no file /home/my create_pack folder/crate.glb.",
      {},
      "There is no file /home/my create_pack folder/crate.glb.",
    ],
    [
      String.raw`C:\a create_pack b\triangleBudget.glb already exists. See get_job.`,
      {},
      String.raw`C:\a create_pack b\triangleBudget.glb already exists. See ${"`catkit job wait`"}.`,
    ],
    // The whole path is named where a part of it was given.
    [
      "There is no file /home/a get_job b.glb.",
      { file: "../a get_job b.glb" },
      "There is no file /home/a get_job b.glb.",
    ],
    [
      "Nearest: old edit_model, plan_models two. list_jobs has more.",
      { candidates: [{ name: "old edit_model" }, { name: "plan_models two" }] },
      "Nearest: old edit_model, plan_models two. `catkit job list` has more.",
    ],
    [
      'find_tools { query: "edit_model" }, then review { models: ["get_job box"] }.',
      {},
      "`catkit model edit --help`, then `catkit review start '[\"get_job box\"]'`.",
    ],
  ] as const)
    assert.equal(explain(text, data), shell);
});

test("a whole session's results translate what CatKit says and nothing else", async (t) => {
  const { call, library } = testEngine(t);
  // Each is data that reads like a call, and is looked for in every result.
  const pack = "My create_pack pack";
  const [chair, table] = ["edit_model chair", "Table for `review`"];
  const folder = "plan_models things";
  const note = "Use get_job { jobId }, then build_models with triangleBudget";
  const to = path.join(library, "my export_models folder");
  const file = `${to}/nothing from get_job.glb`;
  const code = "import parts\nbox()  # blender_refine_model { code }";
  const data = [pack, chair, table, folder, note, to, code];
  const packId = pack;
  const results = new Map<string, number>();
  const ask = async (name: string, input: Record<string, unknown>, owner = "ada update_pack") => {
    const reply = await call(name, input, owner);
    assert.ok(!("running" in reply));
    const { error } = reply as { error?: { message: string; next?: string; details?: object } };
    const raw = reply.ok ? reply.result.data : { message: error!.message, next: error!.next };
    const about = [input, error?.details];
    const shown = reply.ok
      ? answer(raw, input)
      : {
          message: explain(error!.message, about),
          ...(error!.next && { next: explain(error!.next, about) }),
        };
    const count = (value: unknown, part: string) =>
      JSON.stringify(value).split(JSON.stringify(part).slice(1, -1)).length;
    let rest = JSON.stringify(shown);
    for (const part of [
      ...data,
      "edit_model chaise",
      "ada update_pack",
      "nothing from get_job.glb",
    ]) {
      assert.equal(count(shown, part), count(raw, part), `${name}: ${part}\n${rest}`);
      rest = rest.replaceAll(JSON.stringify(part).slice(1, -1), "");
    }
    assert.doesNotMatch(rest, toolNames, name);
    assert.deepEqual(wrongCommands(rest.replaceAll('\\"', '"')), [], name);
    results.set(
      name,
      (results.get(name) ?? 0) + Number(JSON.stringify(shown) !== JSON.stringify(raw)),
    );
    return raw as Record<string, any>;
  };
  await ask("create_pack", { name: pack, style: note });
  await ask("plan_models", {
    packId,
    models: [
      {
        name: chair,
        folder,
        brief: note,
        acceptance: { pivot: { x: "any", y: "any", z: "any", reason: note } },
      },
      { name: table, brief: note, tags: [folder] },
    ],
  });
  await ask("save_pack_note", { packId, title: chair, text: note });
  await ask("pack_notes", { packId });
  await ask("pack_module", { packId, name: "parts", code: `"""${note}"""\n` });
  await ask("build_models", {
    packId,
    models: [
      { model: chair, code, note },
      { model: table, code: "raise" },
    ],
  });
  await ask("pack_module", { packId, name: "parts", code: `"""${chair}"""\n` });
  for (const more of [{}, { modelId: chair }, { module: "parts" }])
    await ask("pack_context", { packId, ...more });
  await ask("list_models", { packId });
  await ask("list_packs", {});
  await ask("export_models", { packId, models: [chair], to });
  await ask("export_models", { packId, models: [chair], to });
  await ask("import_models", { packId, files: [file] });
  await ask("review", { packId, models: [chair], scope: note });
  await ask("claim", { packId, models: [chair], note });
  await ask("edit_model", { packId, modelId: chair, brief: note }, "bo");
  await ask("edit_model", { packId, modelId: "edit_model chaise", brief: note });
  await ask("list_claims", { packId });
  await ask("prepare_release", { packId });
  await ask("workspace_status", {});
  await ask("list_jobs", {});
  // Those that say what to call next.
  for (const name of ["create_pack", "review", "prepare_release", "list_jobs", "pack_module"])
    assert.ok(results.get(name), `${name} explains nothing`);
});

test("the guide, the skills, help and results speak in commands in a shell", () => {
  const texts = [
    ...pages.map(({ name, text }) => [name, say(text)] as const),
    ...operations.map((operation) => [operation.name, operationHelp(operation, wording)] as const),
  ];
  for (const [name, text] of texts) {
    const prose = text.replace(fences, "");
    assert.doesNotMatch(prose, toolNames, name);
    assert.deepEqual(wrongCommands(text), [], name);
  }
});

test("the guide and the skills name only what everyone who reads them has", () => {
  // These two are the studio's as well, under the same name.
  const {
    review: _review,
    prepare_release: _release,
    save_pack_note: _note,
    ...absent
  } = studioOnly;
  const offered = new Set([...definitions.map(({ name }) => name), "guide", "doctor"]);
  const missing = Object.keys(absent).filter((name) => !offered.has(name));
  const named = new RegExp(`\`(${missing.join("|")})\``);
  for (const { name, text } of pages) assert.doesNotMatch(text, named, name);
});

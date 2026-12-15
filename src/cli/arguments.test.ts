import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { CatkitError } from "../shared/errors.ts";
import { loadOperations } from "./install.ts";
import { parseArguments } from "./arguments.ts";
import { readable, resultValue } from "./output.ts";

const operations = await loadOperations();
const parse = (name: string, ...words: string[]) =>
  parseArguments(
    words,
    operations.find((operation) => operation.name === name),
  );

test("flags and words become the operation's input, by its schema", () => {
  assert.deepEqual(
    parse("blender_create_model", "Barrel", "--note", "First", "--code=box()", "--no-preview")
      .input,
    { modelId: "Barrel", note: "First", code: "box()", preview: false },
  );
  // Names make the Id in a flag unnecessary, and a list takes a flag again or a JSON list.
  assert.deepEqual(
    parse(
      "blender_refine_model",
      "--model",
      "Barrel",
      "--reference",
      "Sketch",
      "--reference-ids",
      '["Plan"]',
    ).input,
    { modelId: "Barrel", referenceIds: ["Sketch", "Plan"] },
  );
  assert.deepEqual(parse("import_models", "a b.glb", "c.fbx", "--folder", "Props").input, {
    files: ["a b.glb", "c.fbx"],
    folder: "Props",
  });
  assert.deepEqual(parse("update_pack", "Market", "--triangle-budget", "800").input, {
    packId: "Market",
    triangleBudget: 800,
  });
  assert.deepEqual(parse("change_setting", "paid.dailyLimitUsd", "5").input, {
    name: "paid.dailyLimitUsd",
    value: 5,
  });
  assert.deepEqual(parse("change_setting", "paid.mode", "ask").input, {
    name: "paid.mode",
    value: "ask",
  });
  assert.equal(
    parse("export_models", "Barrel", "--pack", "Market", "--to", "out").input.packId,
    "Market",
  );
});

test("a list's flag takes all its words, and numbers any way they are typed", () => {
  const from = (...words: string[]) => parse("set_playground_camera", "Yard", ...words).input;
  const expected = { sceneId: "Yard", position: [3.6, -2.9, 6.6] };
  assert.deepEqual(from("--position", "3.6", "-2.9", "6.6"), expected);
  assert.deepEqual(from("--position", "3.6,-2.9,6.6"), expected);
  assert.deepEqual(from("--position", "3.6 -2.9 6.6"), expected);
  assert.deepEqual(from("--position", "[3.6, -2.9, 6.6]"), expected);
  assert.deepEqual(from("--position=3.6,-2.9,6.6", "--target", "0", "1", "0"), {
    ...expected,
    target: [0, 1, 0],
  });
  // Numbers end where the next word isn't one, so a name may follow them.
  assert.deepEqual(
    parse("set_playground_camera", "--position", "3.6", "-2.9", "6.6", "Yard").input,
    expected,
  );
  assert.deepEqual(parse("review", "--models", "Crate", "Market stall", "--scope", "x").input, {
    models: ["Crate", "Market stall"],
    scope: "x",
  });
});

test("text and JSON come from files, for code no shell has to quote", (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "catkit words "));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const code = path.join(folder, "barrel.py");
  fs.writeFileSync(code, 'print("it\'s \\"fine\\"")\n');
  const input = path.join(folder, "input.json");
  // Windows editors and PowerShell start a file with a byte order mark.
  fs.writeFileSync(input, '﻿{"note":"From a file","code":"replaced"}');
  assert.deepEqual(
    parse("blender_create_model", "Barrel", "--input", input, "--code", `@${code}`).input,
    { modelId: "Barrel", note: "From a file", code: 'print("it\'s \\"fine\\"")\n' },
  );
  assert.equal(parse("save_pack_note", "@@home", "Text").input.title, "@home");
  assert.throws(
    () => parse("blender_create_model", "B", "--code", "@nowhere.py"),
    /no file .*nowhere/,
  );
});

test("files saved with a byte order mark or as UTF-16 are read as what they say", (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "catkit words "));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const code = 'print("箱 é")\r\n';
  const file = path.join(folder, "crate.py");
  const marked = Buffer.from(`\ufeff${code}`, "utf16le");
  for (const bytes of [
    Buffer.from(code),
    Buffer.from(`\ufeff${code}`),
    marked,
    Buffer.from(marked).swap16(),
  ]) {
    fs.writeFileSync(file, bytes);
    assert.equal(parse("blender_create_model", "B", "--code", `@${file}`).input.code, code);
  }
  // Text that comes as a word is left as it is.
  assert.equal(parse("update_pack", "--style", "\ufeffWarm").input.style, "\ufeffWarm");
});

test("JSON whose quotes the shell took says so, and other mistakes don't", () => {
  const next = (models: string) => {
    try {
      parse("plan_models", "--models", models);
    } catch (error) {
      return (error as CatkitError).next;
    }
    return assert.fail("It was read.");
  };
  // What PowerShell passes on from '[{"name":"Crate","brief":"A crate"}]'.
  assert.match(next("[{name:Crate,brief:A")!, /PowerShell does, put .* --models "@file\.json"/);
  assert.equal(next('[{"name":"Crate"'), undefined);
});

test("--input takes a file with or without its @, JSON itself, and fields by their flags", (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "catkit words "));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const input = path.join(folder, "verdicts.json");
  const verdicts = [{ model: "Crate", verdict: "ready" }];
  fs.writeFileSync(input, JSON.stringify({ review: "review-1", verdicts }));
  const whole = { reviewId: "review-1", verdicts };
  assert.deepEqual(parse("submit_review", "--input", input).input, whole);
  assert.deepEqual(parse("submit_review", "--input", `@${input}`).input, whole);
  assert.deepEqual(parse("submit_review", "--input", JSON.stringify(whole)).input, whole);
  // The ID goes in either place, or in both, where the word counts.
  assert.deepEqual(parse("submit_review", "review-2", "--input", input).input, {
    ...whole,
    reviewId: "review-2",
  });
  fs.writeFileSync(input, JSON.stringify({ verdicts }));
  assert.deepEqual(parse("submit_review", "review-1", "--input", input).input, whole);
  // Words are what the file leaves out.
  assert.deepEqual(
    parse("review_view", "--input", '{"reviewId":"review-1","view":"portrait"}', "Crate").input,
    { reviewId: "review-1", view: "portrait", model: "Crate" },
  );
  assert.throws(() => parse("submit_review", "--input", "[1]"), /one JSON object/);
});

test("what is typed wins over --input, which wins over CATKIT_PACK", (t) => {
  const before = process.env.CATKIT_PACK;
  t.after(() => {
    if (before === undefined) delete process.env.CATKIT_PACK;
    else process.env.CATKIT_PACK = before;
  });
  process.env.CATKIT_PACK = "Env";
  const models = [{ name: "Crate", brief: "" }];
  const file = (more: object) => ["--input", JSON.stringify({ models, ...more })];
  const packOf = (...words: string[]) => parse("plan_models", ...words).input.packId;
  for (const field of ["pack", "packId"]) {
    const input = file({ [field]: "File" });
    assert.equal(packOf(...input, "--pack", "Flag"), "Flag");
    assert.equal(packOf("--pack", "Flag", ...input), "Flag");
    assert.equal(packOf(...input), "File");
  }
  assert.equal(packOf(...file({})), "Env");
  assert.equal(packOf(...file({}), "--pack", "Flag"), "Flag");
  // One field by both its names can't say which one is meant.
  const both = file({ pack: "A", packId: "B" });
  assert.throws(() => packOf(...both), /both "pack" and "packId"/);
  assert.throws(() => packOf(...both, "--pack", "Flag"), /both "pack" and "packId"/);
  // Where the pack is a word, that counts as typed too.
  assert.equal(parse("update_pack", "Word", "--input", '{"pack":"File"}').input.packId, "Word");
  assert.equal(parse("update_pack", "Word", "--pack", "Word").input.packId, "Word");
  assert.throws(() => parse("update_pack", "Word", "--pack", "Flag"), /"Word" and --pack "Flag"/);
  // Other fields, by a flag, a list's flag, a switch turned off, or a word.
  const build = '{"model":"File","note":"File","preview":true,"referenceIds":["File"]}';
  assert.deepEqual(
    parse(
      "blender_refine_model",
      "Word",
      "--input",
      build,
      "--note",
      "Flag",
      "--reference",
      "Flag",
      "--no-preview",
    ).input,
    { packId: "Env", modelId: "Word", note: "Flag", preview: false, referenceIds: ["Flag"] },
  );
  const note = ["--input", '{"title":"File","text":"File"}', "--text", "Flag"];
  assert.deepEqual(parse("save_pack_note", ...note).input, {
    packId: "Env",
    title: "File",
    text: "Flag",
  });
});

test("a flag where a value belongs means the value is missing", () => {
  for (const words of [
    ["--brief", "--help"],
    ["--brief", "-h"],
    ["--brief", "--folder", "Props"],
    ["--brief", "--folder=Props"],
    ["--brief", "--no-wait"],
    ["--brief", "--"],
    ["--tags", "--help"],
    ["--pack", "--brief", "x"],
    ["--pack", ""],
    ["--wait", "--json"],
  ])
    assert.throws(
      () => parse("edit_model", "Crate", ...words),
      new RegExp(`${words[0]} needs a value`),
      words.join(" "),
    );
  const brief = (...words: string[]) => parse("edit_model", "Crate", ...words).input.brief;
  assert.equal(brief("--brief=--help"), "--help");
  assert.equal(brief("--brief", "--nothing of ours"), "--nothing of ours");
  assert.equal(brief("--brief", ""), "");
  // Help is asked for after a list too, and after -- it is a word.
  for (const help of ["--help", "-h"]) {
    const { flags, input } = parse("edit_model", "Crate", "--tags", "a", "b", help);
    assert.deepEqual([flags.help, input.tags], [true, ["a", "b"]]);
  }
  assert.equal(parse("create_pack", "--", "--help").input.name, "--help");
});

test("a list's flag reads @- and @file once, whatever is in them", (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "catkit words "));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const program = `
    const { loadOperations } = await import(${JSON.stringify(new URL("install.ts", import.meta.url).href)});
    const { parseArguments } = await import(${JSON.stringify(new URL("arguments.ts", import.meta.url).href)});
    const operation = (await loadOperations()).find(({ name }) => name === "export_models");
    const words = ["--models", "@-", "--to", "out"];
    console.log(JSON.stringify(parseArguments(words, operation).input.models));`;
  for (const [piped, models] of [
    ["Gate", ["Gate"]],
    // As `echo` ends it.
    ["Market stall\n", ["Market stall"]],
    ["Gate\r\n", ["Gate"]],
    ['["Gate", "Post"]\n', ["Gate", "Post"]],
    ["@home", ["@home"]],
  ] as const) {
    const { stdout, stderr } = spawnSync(process.execPath, ["--input-type=module", "-e", program], {
      input: piped,
      encoding: "utf8",
    });
    assert.deepEqual(JSON.parse(stdout || "null"), models, stderr);
    const file = path.join(folder, "models.txt");
    fs.writeFileSync(file, piped);
    assert.deepEqual(parse("export_models", "--models", `@${file}`).input.models, models);
  }
  assert.deepEqual(parse("export_models", "--models", "@@home").input.models, ["@home"]);
});

test("a wrong flag, word or number is refused with what was meant", () => {
  assert.throws(
    () => parse("update_pack", "Market", "--styel", "x"),
    /no flag --styel\. Nearest: --style/,
  );
  assert.throws(() => parse("update_pack", "Market", "Other"), /Unexpected "Other"/);
  assert.throws(() => parse("update_pack", "--triangle-budget", "many"), /takes a number/);
  assert.throws(() => parse("update_pack", "--style"), /--style needs a value/);
});

test("results read well as text, and as one JSON value with the images' files", () => {
  const value = resultValue(
    {
      data: { name: "Barrel", size: [1, 2, 3], notes: [], failed: [{ model: "Crate" }] },
      images: [{ path: "/a.png", mimeType: "image/png" }],
    },
    { jobId: "job-1" },
  );
  assert.deepEqual(value, {
    name: "Barrel",
    size: [1, 2, 3],
    notes: [],
    failed: [{ model: "Crate" }],
    images: ["/a.png"],
    jobId: "job-1",
  });
  assert.equal(
    readable(value),
    "name: Barrel\nsize: 1 × 2 × 3\nnotes: none\nfailed:\n  - model: Crate\nimages:\n  - /a.png\njobId: job-1",
  );
});

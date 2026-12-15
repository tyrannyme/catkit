import fs from "node:fs";
import path from "node:path";
import type { JsonSchema, OperationInfo } from "../engine/protocol.ts";
import { CatkitError } from "../shared/errors.ts";
import { decodeText } from "../shared/decode-text.ts";
import { nearest } from "../shared/nearest.ts";

/** The command's own flags, which every operation takes. */
export const commonFlags: Record<string, { takes?: string; help: string }> = {
  pack: { takes: "PACK", help: "The pack, by name or ID. Or set CATKIT_PACK." },
  as: { takes: "NAME", help: "Who you are, for claims and fair turns. Or set CATKIT_AGENT." },
  library: { takes: "FOLDER", help: "The library to use. Or set CATKIT_LIBRARY." },
  input: {
    takes: "FILE",
    help: "Read the whole input as JSON from a file, or - for stdin. Words and flags add to it.",
  },
  json: { help: "Print JSON, as when the output is piped." },
  text: { help: "Print text, even when the output is piped." },
  images: {
    takes: "FOLDER",
    help: "Also copy the result's pictures to this folder, to keep them.",
  },
  wait: { takes: "SECONDS", help: "Give up waiting after this long, with exit code 7." },
  "no-wait": { help: "Start the job and print its ID." },
  standalone: { help: "Run without the shared engine, for sandboxes." },
  "blender-port": { takes: "PORT", help: "Use the Blender that runs on this port." },
  help: { help: "Show this." },
};

export interface Parsed {
  flags: Record<string, string | true>;
  /** The operation's fields, from its own flags and words. */
  input: Record<string, unknown>;
}

const wrong = (message: string, next?: string) => new CatkitError("bad_input", message, next);
export const flagOf = (field: string) =>
  field.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

/** A field's flag as help shows it: `model` for modelId, `reference` for referenceIds, as names do for IDs. */
export function flagFor(field: string, properties: Record<string, JsonSchema>): string {
  const short = field.replace(/Ids?$/, "");
  return flagOf(Object.hasOwn(properties, short) ? field : short);
}

export const typesOf = (schema: JsonSchema): string[] =>
  (schema.anyOf ?? [schema]).flatMap((option) => option.type ?? []);

const isNumeric = (schema: JsonSchema) =>
  typesOf(schema).length > 0 &&
  typesOf(schema).every((type) => type === "number" || type === "integer");

/** `@file` is the file's text, so code and long briefs need no quoting. `@@` starts with one @. */
function textOf(value: string): string {
  if (value.startsWith("@@")) return value.slice(1);
  if (value === "@-") return decodeText(fs.readFileSync(0));
  if (!value.startsWith("@")) return value;
  const file = path.resolve(value.slice(1));
  if (!fs.existsSync(file)) throw wrong(`There is no file ${file}.`);
  return decodeText(fs.readFileSync(file));
}

function json(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    const unquoted = /^\s*[[{]\s*[^\s\]}]/.test(text) && !text.includes('"');
    throw wrong(
      `${what} isn't valid JSON: ${(error as Error).message}`,
      unquoted
        ? `If the shell took out its quotes, as PowerShell does, put the JSON in a file: ${what} "@file.json".`
        : undefined,
    );
  }
}

/** A text as the value its field takes. */
function valueOf(text: string, schema: JsonSchema, name: string): unknown {
  const types = typesOf(schema);
  if (types.includes("number") || types.includes("integer")) {
    if (text.trim() && Number.isFinite(Number(text))) return Number(text);
    if (types.length === 1) throw wrong(`${name} takes a number, not ${JSON.stringify(text)}.`);
  }
  if (types.includes("boolean") && /^(true|false)$/.test(text)) return text === "true";
  if (types.includes("object") || types.includes("array")) return json(text, name);
  if (text === "null" && !types.includes("string")) return null;
  return text;
}

/** One text for a list: an item, or the whole list as JSON. */
function itemsOf(text: string, schema: JsonSchema, name: string): unknown[] {
  const item = schema.items ?? {};
  if (text.trimStart().startsWith("[")) return json(text, name) as unknown[];
  // "3.6,2.9,6.6" and "3.6 2.9 6.6" are three numbers, however the shell passed them.
  if (isNumeric(item) && /[\s,]/.test(text.trim()))
    return text
      .trim()
      .split(/[\s,]+/)
      .map((part) => valueOf(part, item, name));
  // `echo` and editors end what they write with a new line, which no item has.
  return [valueOf(text.replace(/\r?\n$/, ""), item, name)];
}

/** The field a flag names: its own name, one of a list, or without the Id that names make unnecessary. */
function fieldFor(flag: string, properties: Record<string, JsonSchema>): string | undefined {
  const name = flag.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
  const one = name.replace(/s$/, "");
  return [name, `${name}Id`, `${one}s`, `${one}Ids`].find((field) =>
    Object.hasOwn(properties, field),
  );
}

/**
 * The whole input from `--input`: a file with or without its @, `-` for stdin, or the JSON
 * itself. Its fields go by their own names or by their flags': reviewId or review.
 */
function wholeInput(given: string, properties: Record<string, JsonSchema>) {
  const inline = /^\s*[[{]/.test(given);
  const text = inline ? given : textOf(given.startsWith("@") ? given : `@${given}`);
  const whole = json(text, "--input") as Record<string, unknown>;
  if (!whole || typeof whole !== "object" || Array.isArray(whole))
    throw wrong(
      "--input takes the whole input as one JSON object, with each field by its name.",
      "A single field takes a file too: --FLAG @file.",
    );
  const names = new Map<string, string>();
  for (const name of Object.keys(whole)) {
    const own = Object.hasOwn(properties, name);
    const field = (!own && fieldFor(flagOf(name), properties)) || name;
    if (names.has(field))
      throw wrong(`--input has both "${names.get(field)}" and "${name}", which are one field.`);
    names.set(field, name);
  }
  return Object.fromEntries([...names].map(([field, name]) => [field, whole[name]]));
}

/** Reads an operation's flags and words by its schema. */
export function parseArguments(words: string[], operation?: OperationInfo): Parsed {
  const properties = operation?.inputSchema.properties ?? {};
  const flags: Parsed["flags"] = {};
  const given: Record<string, unknown> = {};
  const loose: string[] = [];
  const turnedOff = (flag: string) =>
    flag.startsWith("no-") ? fieldFor(flag.slice(3), properties) : undefined;
  /** Whether a word is one of the flags this command takes, and so no flag's value. */
  const isFlag = (word: string): boolean => {
    if (word === "-h" || word === "--") return true;
    const flag = /^--([^=]+)/.exec(word)?.[1];
    return (
      flag !== undefined &&
      (Object.hasOwn(commonFlags, flag) || Boolean(fieldFor(flag, properties) ?? turnedOff(flag)))
    );
  };
  /** The words from here on that belong to a list's flag: `--position 3.6 2.9 6.6`, `--tags a b`. */
  const restOfList = (schema: JsonSchema, at: number): string[] => {
    const numbers = isNumeric(schema.items ?? {});
    const end = words.findIndex(
      (word, index) =>
        index >= at &&
        (numbers ? !Number.isFinite(Number(word || NaN)) : word.startsWith("--") || word === "-h"),
    );
    return words.slice(at, end < 0 ? undefined : end);
  };
  const add = (field: string, word: string, name: string) => {
    const schema = properties[field]!;
    // Read once: stdin has nothing more to give the second time.
    const text = textOf(word);
    if (typesOf(schema).includes("array"))
      given[field] = [...((given[field] as unknown[]) ?? []), ...itemsOf(text, schema, name)];
    else given[field] = valueOf(text, schema, name);
  };
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at]!;
    if (word === "--") {
      loose.push(...words.slice(at + 1));
      break;
    }
    if (!word.startsWith("--") && word !== "-h") {
      loose.push(word);
      continue;
    }
    const equals = word.indexOf("=");
    const flag = word === "-h" ? "help" : word.slice(2, equals < 0 ? undefined : equals);
    const attached = equals < 0 ? undefined : word.slice(equals + 1);
    const common = commonFlags[flag];
    const next = () => {
      const value = attached ?? words[(at += 1)];
      const isMissing = value === undefined || (common && !value);
      if (isMissing || (attached === undefined && isFlag(value)))
        throw wrong(
          `--${flag} needs a value${value ? `, and ${value} is a flag` : ""}.`,
          value && `If that is the value, write --${flag}=${value}.`,
        );
      return value;
    };
    const field = fieldFor(flag, properties);
    // A field called as one of the command's own flags, such as a note's text, comes first.
    if (field && (!common || field === flag)) {
      const schema = properties[field]!;
      const isSwitch = typesOf(schema).join() === "boolean";
      add(field, isSwitch ? (attached ?? "true") : next(), `--${flag}`);
      if (attached === undefined && typesOf(schema).includes("array")) {
        const more = restOfList(schema, at + 1);
        for (const value of more) add(field, value, `--${flag}`);
        at += more.length;
      }
    } else if (common) flags[flag] = common.takes ? next() : true;
    else {
      const off = turnedOff(flag);
      if (off) given[off] = false;
      else {
        const known = [...Object.keys(properties).map(flagOf), ...Object.keys(commonFlags)];
        throw wrong(
          `There is no flag --${flag}. Nearest: ${nearest(flag, known, (item) => item)
            .slice(0, 3)
            .map((item) => `--${item}`)
            .join(", ")}.`,
          operation && `\`catkit ${operation.cli.path} --help\` lists them.`,
        );
      }
    }
  }
  const { positional = [] } = operation?.cli ?? {};
  const takesPack = Object.hasOwn(properties, "packId");
  const whole = typeof flags.input === "string" ? wholeInput(flags.input, properties) : {};
  const open = positional.filter((field) => given[field] === undefined);
  // A word is what the file leaves out, and takes a field's place when nothing is left out.
  const left = open.filter((field) => whole[field] === undefined);
  const places = left.length ? left : open;
  for (const [index, word] of loose.entries()) {
    const last = places.at(-1);
    const field = places[index] ?? (last && typesOf(properties[last]!).includes("array") && last);
    if (!field)
      throw wrong(
        `Unexpected ${JSON.stringify(word)}.`,
        operation && `\`catkit ${operation.cli.path} --help\` shows what it takes.`,
      );
    add(field, word, field);
  }
  if (takesPack && flags.pack !== undefined) {
    if (given.packId !== undefined && given.packId !== flags.pack)
      throw wrong(
        `${JSON.stringify(given.packId)} and --pack ${JSON.stringify(flags.pack)} both name the pack. Give one.`,
      );
    given.packId = flags.pack;
  }
  const input: Record<string, unknown> = { ...whole, ...given };
  if (takesPack && input.packId === undefined && process.env.CATKIT_PACK)
    input.packId = process.env.CATKIT_PACK;
  return { flags, input };
}

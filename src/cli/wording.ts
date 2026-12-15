import type { OperationInfo } from "../engine/protocol.ts";
import { flagFor } from "./arguments.ts";

/**
 * CatKit's texts name its operations as MCP clients call them: `build_models { module }`.
 * A shell has commands instead, so what it prints passes through here: `catkit model
 * build-many --module MODULE`. Both come from the operations themselves.
 */

/**
 * The fields of a result where CatKit explains something, such as what to call next. Every
 * other one is data, shown as it is: names, paths, code and what people wrote.
 */
const explains = new Set(
  (
    "message next error reason detail fix change replace answer call larger picture godot verification " +
    "outdatedNext clipsNext expressionsNext objectsNote workCheckpointNote allImporters " +
    "objectsOmitted createdObjectsOmitted"
  ).split(" "),
);
/** A check's notes are CatKit's own words, and the reasons in a model's acceptance the plan's. */
const fieldIn = (parent: string, name: string) =>
  parent === "acceptance" ? parent : parent === "checks" && name === "notes" ? "message" : name;
/** Data inside an explanation: a quoted name, but not a search's words, or a file's whole path. */
const quoted = /(?<!query: )"(?:[^"\\\n]|\\.)*"|“[^”\n]*”/g;
const path =
  /(?<![\w./\\<:])(?:[A-Za-z]:)?[\\/](?=[\w.])(?:[^\n`"]*[\\/])?(?:[^\n`"\\/]*?\.[A-Za-z]\w*|[^\s`"]*)/g;
/** A field's name, as `sentence` turns it into a flag. */
const fieldName = /(?<!\w)[a-z]+[A-Z]/;
/** Stands for data while the words around it are translated, in characters nothing else uses. */
const placeFor = (index: number) => `\ue000${index}\ue001`;

/** Every text in a value, but the names of operations, which are translated themselves. */
function textsIn(value: unknown, key = ""): string[] {
  if (typeof value === "string") return key === "operation" || explains.has(key) ? [] : [value];
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([name, item]) =>
    textsIn(item, Array.isArray(value) ? key : fieldIn(key, name)),
  );
}
/** The relay's own tool that searches the others. */
const findTools = "find_tools";

/** A value in a call, as a shell takes it. */
function argument(value: string): string {
  const text = value.trim();
  if (/^"(?:[^"\\]|\\.)*"$/.test(text)) {
    const words = JSON.parse(text) as string;
    if (/^[\w./@:-]+$/.test(words)) return words;
    // In double quotes a shell still reads these.
    return /["\\$`]/.test(words) ? `'${words.replaceAll("'", `'\\''`)}'` : text;
  }
  if (/^[\w.-]+$/.test(text)) return text;
  return `'${json(text).replaceAll("'", `'\\''`)}'`;
}

/** `{ path }` as the JSON a shell needs: `{"path":"PATH"}`. */
function json(text: string): string {
  const full = text
    .replace(
      /([{,]\s*)(\w+)(?=\s*[,}])/g,
      (_, before, key) => `${before}"${key}":"${key.toUpperCase()}"`,
    )
    .replace(/([{,]\s*)(\w+)\s*:/g, '$1"$2":');
  try {
    return JSON.stringify(JSON.parse(full));
  } catch {
    return text;
  }
}

/** Splits "a, b: [1, 2], c" at the commas outside brackets and quotes. */
function parts(text: string): string[] {
  const found = [""];
  let depth = 0;
  let quoted = false;
  for (const [letter] of text.matchAll(/\\.|[^]/g)) {
    if (letter === '"') quoted = !quoted;
    if (!quoted && "[{(".includes(letter)) depth += 1;
    if (!quoted && "]})".includes(letter)) depth -= 1;
    if (letter === "," && !depth && !quoted) found.push("");
    else found[found.length - 1] += letter;
  }
  return found.map((part) => part.trim()).filter(Boolean);
}

export function shellWording(operations: OperationInfo[]) {
  const known = new Map(operations.map((item) => [item.name, item]));
  const fieldsOf = ({ inputSchema }: OperationInfo) => inputSchema.properties ?? {};

  /** `--model` or `--rebuild`, with the value after it. */
  const flag = (operation: OperationInfo, field: string, value?: string): string => {
    const properties = fieldsOf(operation);
    const name = flagFor(field, properties);
    const isSwitch = properties[field]?.type === "boolean";
    if (isSwitch && value?.trim() === "false") return `--no-${name}`;
    if (value === undefined || isSwitch) return `--${name}`;
    return `--${name} ${argument(value)}`;
  };

  /** The command for a call, such as `get_job { jobId: "job-1" }`. */
  const command = (operation: OperationInfo, given?: string): string => {
    const { cli } = operation;
    const said = [`catkit ${cli.path}`];
    const places: string[] = [];
    const fields = (given === undefined ? [] : parts(given)).map(
      (part) => /^(\w+)\s*(?::\s*([\s\S]*))?$/.exec(part) ?? [part, part],
    );
    // A word's place says which field it is, so after one that is left out come flags.
    const words = cli.positional.filter((field) => field !== "packId");
    const without = words.findIndex((field) => !fields.some((item) => item[1] === field));
    const placed = without < 0 ? words : words.slice(0, without);
    for (const [, field, value] of fields as [string, string, string?][]) {
      const schema = fieldsOf(operation)[field];
      const name = flagFor(field, fieldsOf(operation)).toUpperCase();
      const id = /Ids?$/.test(field) && !cli.positional.includes(field) ? "ID" : name;
      const place = value === undefined ? id : argument(value);
      if (placed.includes(field)) places[placed.indexOf(field)] = place;
      else if (value !== undefined || schema?.type === "boolean")
        said.push(flag(operation, field, value));
      else said.push(`--${flagFor(field, fieldsOf(operation))} ${id}`);
    }
    said.splice(1, 0, ...places);
    return said.join(" ");
  };

  const names = [...known.keys(), findTools].sort((a, b) => b.length - a.length);
  let braced = String.raw`[^{}]*`;
  for (let depth = 0; depth < 4; depth += 1) braced = String.raw`(?:[^{}]|\{${braced}\})*`;
  /** A tool's name, with its field after a dot or the call's input in braces. */
  const call = new RegExp(
    String.raw`(\`?)(?<![\w./-])(${names.join("|")})(?:\.(\w+)(?!\()|\s*\{(${braced})\})?(?![\w-])(\`?)`,
    "g",
  );

  /** One paragraph or list item; `about` is the operation whose help or error it is. */
  function sentence(text: string, about?: OperationInfo): string {
    const mentioned = about ? [about] : [];
    const commands = text.replace(
      call,
      (whole, open: string, name: string, field?: string, given?: string, close = "", at = 0) => {
        // Commands are several words, so they are set off from the sentence around them.
        const inside = text.slice(0, at).split("`").length % 2 === 0;
        const mark = open || close || inside || whole === text.trim() ? "" : "`";
        // `review` and `claim` are words too: only a call or code means the tool.
        const alone = open && close && !field;
        if (!name.includes("_") && !alone && given === undefined) return whole;
        if (name === findTools) {
          const wanted = /query: "(.*)"/.exec(given ?? "")?.[1];
          const found = wanted && known.get(wanted);
          const search = `catkit tools${wanted ? ` ${wanted}` : ""}`;
          return `${open}${mark}${found ? `catkit ${found.cli.path} --help` : search}${mark}${close}`;
        }
        const operation = known.get(name)!;
        mentioned.push(operation);
        const more = field ? ` ${flag(operation, field)}` : "";
        return `${open}${mark}${command(operation, given)}${more}${mark}${close}`;
      },
    );
    if (!mentioned.length) return commands;
    const owner = (field: string) =>
      mentioned.find((operation) => Object.hasOwn(fieldsOf(operation), field));
    return (
      commands
        // `rebuild: true` and `referenceIds` beside a command are its flags.
        .replace(/`([a-z]\w*)(?:: ([^`]+))?`/g, (whole, field: string, value?: string) => {
          const operation = owner(field);
          return operation ? `\`${flag(operation, field, value)}\`` : whole;
        })
        .replace(/(?<![\w`.{-])([a-z]\w*): (true|false|"[^"]*")/g, (whole, field, value) => {
          const operation = owner(field);
          return operation ? flag(operation, field, value) : whole;
        })
        .replace(/(?<![\w`."{-])[a-z]+(?:[A-Z][a-z]+)+(?![\w`:[.(])/g, (field) => {
          const operation = owner(field);
          return operation ? `--${flagFor(field, fieldsOf(operation))}` : field;
        })
    );
  }

  /** A whole text: each paragraph and list item by itself, and code without its flags. */
  const say = (text: string, about?: OperationInfo): string =>
    text
      .split(/(^```[\s\S]*?^```$)/m)
      .map((block) =>
        block.startsWith("```")
          ? block
          : block
              .split(/(\n\s*\n|\n(?=\s*(?:[-*]|\d+\.) ))/)
              .map((part) => sentence(part, about))
              .join(""),
      )
      .join("");

  /** A message around data, which stays as it is: what is quoted, paths, and texts in `data`. */
  const explain = (text: string, data: unknown, about?: OperationInfo): string => {
    const kept: string[] = [];
    const keep = (part: string) =>
      say(part) === part && !fieldName.test(part) ? part : placeFor(kept.push(part) - 1);
    // A path is often given from here and named in full, so its folders count one by one.
    const parts = textsIn(data).flatMap((item) => item.split(/[\\/\n]|^@|^--[\w-]+=/));
    let said = text;
    for (const part of [...new Set(parts)].sort((a, b) => b.length - a.length))
      if (part.trim() && said.includes(part)) said = said.replaceAll(part, keep);
    said = say(said.replace(quoted, keep).replace(path, keep), about);
    // One may hold those kept before it.
    for (const [index, part] of [...kept.entries()].reverse())
      said = said.replaceAll(placeFor(index), () => part);
    return said;
  };

  /** An operation's answer, with what CatKit explains in it as commands; `given` was its input. */
  const answer = (whole: unknown, given?: unknown): unknown => {
    const data = textsIn([whole, given]);
    const told = (value: unknown, key: string): unknown => {
      if (typeof value === "string") {
        if (key === "operation") return known.get(value)?.cli.path ?? value;
        return explains.has(key) ? explain(value, data) : value;
      }
      if (Array.isArray(value)) return value.map((item) => told(item, key));
      if (!value || typeof value !== "object") return value;
      return Object.fromEntries(
        Object.entries(value).map(([name, item]) => [name, told(item, fieldIn(key, name))]),
      );
    };
    return told(whole, "");
  };

  return { say, explain, answer };
}

export type Wording = ReturnType<typeof shellWording>;

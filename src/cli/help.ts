import type { JsonSchema, OperationInfo } from "../engine/protocol.ts";
import { commonFlags, flagFor, typesOf } from "./arguments.ts";
import { exitCodes } from "./output.ts";
import { limits, shapeOf, size } from "./shape.ts";
import type { Wording } from "./wording.ts";

const flag = (description: string): JsonSchema => ({ type: "boolean", description });
const word: JsonSchema = { type: "string" };
const words: JsonSchema = { type: "array", items: word };

/** Commands that run no operation, with the flags and words they take besides the common ones. */
export const ownCommands: OperationInfo[] = (
  [
    ["tools", "Search the commands, Blender helpers, skills and guide pages", { words }],
    ["tool", "Run any operation by the name MCP clients call it", { name: word }],
    [
      "mcp",
      "Serve an MCP client over stdin and stdout",
      { allTools: flag("List every tool, instead of the main ones and a search.") },
    ],
    [
      "setup",
      "Print the entry that adds CatKit to an MCP client: claude, codex or cursor",
      { client: word, write: flag("Save it in this folder's settings for claude or cursor.") },
    ],
    ["start", "Start the engine now, instead of with the first command that needs it", {}],
    ["status", "Show the engine and its jobs", {}],
    [
      "stop",
      "Stop the engine, once it has no work",
      { force: flag("Stop it now. Running jobs end unsaved.") },
    ],
    [
      "daemon",
      "Run the engine here instead of in the background",
      { idleMinutes: { type: "number", description: "End after this long without work." } },
    ],
    [
      "blender serve",
      "Run a Blender that other commands use with --blender-port",
      { port: { type: "integer", description: "Where it listens.", default: 9877 } },
    ],
    ["version", "Print CatKit's version, or with --json also where it is", {}],
  ] satisfies [string, string, Record<string, JsonSchema>][]
).map(([path, summary, properties]: [string, string, Record<string, JsonSchema>]) => ({
  name: "",
  summary,
  description: `${summary}.`,
  kind: "read",
  inputSchema: { type: "object", properties },
  annotations: { readOnlyHint: false },
  listed: false,
  person: true,
  cli: {
    path,
    positional: Object.keys(properties).filter((field) => !properties[field]!.description),
  },
}));

/** What to type after a flag. */
function valueName(schema: JsonSchema): string {
  if (schema.enum) return schema.enum.join("|");
  if (schema.anyOf) return [...new Set(schema.anyOf.map(valueName))].join("|");
  if (schema.type === "array") {
    const item = valueName(schema.items ?? {});
    const length = size(schema);
    if (length && item === "NUMBER") return ["X", "Y", "Z", "W"].slice(0, length).join(" ");
    return item === "JSON" ? item : `${item}...`;
  }
  if (schema.type === "object") return "JSON";
  return schema.type === "boolean" ? "" : String(schema.type ?? "value").toUpperCase();
}

/** The limits of a number, or of each number in a list such as a position. */
const numberLimits = (schema: JsonSchema): string =>
  [schema, ...(schema.anyOf ?? []), ...(schema.items ? [schema.items] : [])]
    .map(limits)
    .find(Boolean) ?? "";

/** Whether a flag's value is written as JSON, so that help must show what goes in it. */
export const takesJson = (schema: JsonSchema): boolean =>
  valueName(schema)
    .split("|")
    .some((name) => name === "JSON");

/** An example value in single quotes. Windows' PowerShell takes out the quotes inside, so there a file is the way. */
const example = (value: unknown) => `'${JSON.stringify(value)}'`;

const asText = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

export const indented = (rows: [string, string][]) => {
  const width = Math.min(30, Math.max(...rows.map(([left]) => left.length)));
  return rows.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`.trimEnd()).join("\n");
};

export function operationHelp(operation: OperationInfo, { say }: Wording): string {
  const { cli, description, inputSchema, kind, examples = {} } = operation;
  const { properties = {}, required = [] } = inputSchema;
  const places = cli.positional.map((field) => {
    const label =
      flagFor(field, properties).toUpperCase() +
      (typesOf(properties[field]!).includes("array") ? "..." : "");
    const optional = operation.name ? !required.includes(field) || field === "packId" : false;
    return optional ? `[${label}]` : label;
  });
  const flags = Object.entries(properties)
    .filter(([field]) => field !== "waitSeconds" && field !== "packId")
    // A command of its own says what its words are.
    .filter(([field]) => operation.name || !cli.positional.includes(field))
    .flatMap(([field, schema]): [string, string][] => {
      const must = required.includes(field) ? " (required)" : "";
      const on = schema.type === "boolean" && schema.default === true;
      const range = takesJson(schema) ? "" : numberLimits(schema);
      const initial =
        schema.type === "boolean" || [undefined, "", "[]"].includes(asText(schema.default))
          ? ""
          : ` [${asText(schema.default)}]`;
      const flag = `--${on ? "no-" : ""}${flagFor(field, properties)}`;
      const said = say(schema.description ?? "", operation);
      // The flag is the switch's "no": "False skips the picture" is what it does.
      const about = on
        ? said.startsWith("False ")
          ? said.replace(/^False (\w)/, (_, letter: string) => letter.toUpperCase())
          : `Turns this off: ${said}`
        : said;
      const rows: [string, string][] = [
        [
          `${flag} ${valueName(schema)}`.trimEnd(),
          `${about}${range && ` (${range})`}${must}${initial}`.trim(),
        ],
      ];
      if (takesJson(schema)) rows.push(["", shapeOf(schema, say)]);
      if (field in examples) rows.push(["", `Such as ${flag} ${example(examples[field])}`]);
      return rows;
    });
  return [
    `catkit ${cli.path} ${places.join(" ")}`.trimEnd(),
    say(description, operation),
    ...(flags.length ? [`Its own flags:\n${indented(flags)}`] : []),
    ...(operation.name
      ? [
          `Models, scenes and packs go by name, folder/name or ID. Text and JSON can come from a file: "@file".${process.platform === "win32" ? " PowerShell takes the quotes out of JSON, so keep it in a file there." : ""}`,
        ]
      : []),
    ...(kind === "read" || kind === "write"
      ? []
      : ["It runs as a job and waits for it. --no-wait prints the job's ID instead."]),
    "`catkit --help` lists the flags every command takes.",
  ].join("\n\n");
}

export function groupHelp(noun: string, operations: OperationInfo[]): string {
  const rows = operations
    .filter(({ cli }) => cli.path.split(" ")[0] === noun)
    .map(({ cli, summary }): [string, string] => [cli.path, summary]);
  return `${indented(rows)}\n\n\`catkit ${rows[0]![0]} --help\` shows what a command takes.`;
}

export function help(operations: OperationInfo[]): string {
  const nouns = new Map<string, string[]>();
  for (const { cli, summary } of operations) {
    const [noun, verb] = cli.path.split(" ") as [string, string?];
    nouns.set(noun, [...(nouns.get(noun) ?? []), verb ?? summary]);
  }
  const common = Object.entries(commonFlags).map(([flag, { takes, help }]): [string, string] => [
    `--${flag}${takes ? ` ${takes}` : ""}`,
    help,
  ]);
  const own: [string, string][] = [
    ["guide [TOPIC]", "How to work with CatKit: start here"],
    ["doctor", "Check that everything CatKit needs is there"],
    ["open [PACK]", "Open the CatKit app on a pack"],
    ...ownCommands.map(({ cli, summary }): [string, string] => [
      [cli.path, ...cli.positional.map((field) => field.toUpperCase())].join(" "),
      summary,
    ]),
  ];
  return [
    "CatKit makes 3D models and asset packs with Blender Python, for you or your agent.",
    `Start here: catkit guide, catkit doctor\n\n${indented(own)}`,
    `Commands; \`catkit NOUN\` says what each does:\n${indented(
      [...nouns].map(([noun, verbs]) => [noun, verbs.join(", ")]),
    )}`,
    `Flags every command takes, after its name:\n${indented(common)}`,
    `Exit codes: ${exitCodes}.`,
  ].join("\n\n");
}

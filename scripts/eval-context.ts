/**
 * Prints the size of the text CatKit's agent reads on every step, in bytes: the
 * shared instructions, the model's guidance, each tool's description and JSON schema,
 * and the skill catalog. Trimming that text is only worth doing if it is measurable:
 *   pnpm eval:context [--model <id>] [--json]
 * Deferred tools (`deferred: true`) stay out of the model's tool list until the agent
 * finds one with `eve__search`, and skill bodies load only when the agent asks for one,
 * so both are listed apart and left out of the total. Bytes are UTF-8; a token is roughly 3.5 to 4 of them.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";
import { guidanceByModel, guidanceForModel } from "../agent/lib/instruction-guidance.ts";
import { objectSchema } from "../agent/lib/tool-schema.ts";
import { conductorModelId } from "../src/shared/models.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const { values } = parseArgs({
  args: process.argv.slice(2),
  options: { model: { type: "string" }, json: { type: "boolean" } },
});
const model = conductorModelId(values.model ?? "gpt-6-luna");
const bytes = (text: string) => Buffer.byteLength(text, "utf8");

type Row = {
  name: string;
  bytes: number;
  description?: number;
  schema?: number;
  deferred?: boolean;
};

const instructions: Row[] = [
  {
    name: "instructions.md",
    bytes: bytes(fs.readFileSync(path.join(root, "agent/instructions.md"), "utf8")),
  },
  { name: `guidance for ${model}`, bytes: bytes(guidanceForModel(model)) },
];

type ToolShape = { description?: unknown; inputSchema?: unknown; deferred?: unknown };

// A dynamic tool (`defineDynamic`) gives its definition when Eve asks before a model call.
const { ContextContainer, contextStorage } = await import(
  new URL("context/container.js", import.meta.resolve("eve")).href
);
const dynamic = Symbol.for("eve.dynamic");

async function definition(module: { default: unknown }): Promise<ToolShape | undefined> {
  const value = module.default as ToolShape & { [dynamic]?: (ctx: unknown) => unknown };
  if (typeof value.description === "string") return value;
  const resolve = value[dynamic];
  return resolve
    ? contextStorage.run(
        new ContextContainer(),
        async () => (await resolve({ messages: () => [] })) as ToolShape,
      )
    : undefined;
}

/** The JSON Schema the model is sent for a tool's input, whether it is a Zod schema or one of Eve's own. */
function inputJsonSchema(schema: unknown): unknown {
  if (schema && typeof schema === "object" && "_zod" in schema)
    return objectSchema(z.toJSONSchema(schema as z.ZodType, { io: "input" }));
  const standard = (schema as { "~standard"?: { jsonSchema?: { input?: Function } } })?.[
    "~standard"
  ];
  if (standard?.jsonSchema?.input) return standard.jsonSchema.input({ target: "draft-2020-12" });
  throw new Error("A tool has an input schema this script cannot convert.");
}

const toolsDir = path.join(root, "agent/tools");
const allTools: Row[] = [];
for (const file of fs.readdirSync(toolsDir).filter((name) => name.endsWith(".ts"))) {
  const tool = await definition(await import(pathToFileURL(path.join(toolsDir, file)).href));
  if (typeof tool?.description !== "string") throw new Error(`${file} has no static definition.`);
  const schema = JSON.stringify(inputJsonSchema(tool.inputSchema));
  const description = bytes(tool.description);
  allTools.push({
    name: path.basename(file, ".ts"),
    bytes: description + bytes(schema),
    description,
    schema: bytes(schema),
    deferred: tool.deferred === true,
  });
}
allTools.sort((a, b) => b.bytes - a.bytes);
const tools = allTools.filter((row) => !row.deferred);
const deferredTools = allTools.filter((row) => row.deferred);

const skillsDir = path.join(root, "agent/skills");
const catalog: Row[] = [];
const bodies: Row[] = [];
for (const name of fs.readdirSync(skillsDir).sort()) {
  const file = path.join(skillsDir, name, "SKILL.md");
  if (!fs.existsSync(file)) continue;
  const text = fs.readFileSync(file, "utf8");
  const description = /^description: (.*)$/m.exec(text)?.[1] ?? "";
  catalog.push({ name, bytes: bytes(name) + bytes(description) });
  bodies.push({ name, bytes: bytes(text) });
}
catalog.sort((a, b) => b.bytes - a.bytes);
bodies.sort((a, b) => b.bytes - a.bytes);

const sum = (rows: Row[]) => rows.reduce((total, row) => total + row.bytes, 0);
const total = sum(instructions) + sum(tools) + sum(catalog);

if (values.json) {
  console.log(
    JSON.stringify({
      model,
      total,
      instructions,
      tools,
      deferredTools,
      skillCatalog: catalog,
      skillBodies: bodies,
    }),
  );
} else {
  const n = (value: number) => value.toLocaleString("en-US");
  const wide = (value: number | undefined) => (value === undefined ? "" : n(value)).padStart(9);
  const guidanceModels = Object.keys(guidanceByModel).join(", ");
  console.log(`Model-facing text for ${model}, in UTF-8 bytes\n`);
  console.log("Instructions");
  for (const row of instructions) console.log(`${wide(row.bytes)}  ${row.name}`);
  console.log(`  (guidance exists for ${guidanceModels}; other models use Sol's)\n`);
  const toolTable = (rows: Row[], label: string) => {
    console.log(`${"total".padStart(9)}${"description".padStart(13)}${"schema".padStart(9)}  tool`);
    for (const row of rows)
      console.log(
        `${wide(row.bytes)}${wide(row.description).padStart(13)}${wide(row.schema)}  ${row.name}`,
      );
    const part = (key: "description" | "schema") =>
      rows.reduce((total, row) => total + (row[key] ?? 0), 0);
    console.log(
      `${wide(sum(rows))}${wide(part("description")).padStart(13)}${wide(part("schema"))}  ${label}\n`,
    );
  };
  console.log(`Tools listed on every call: ${tools.length}, largest first`);
  toolTable(tools, "listed tools");
  console.log(
    `Deferred tools: ${deferredTools.length}, found with eve__search when needed (not in the total)`,
  );
  toolTable(deferredTools, "deferred tools");
  console.log(`Skill catalog: ${catalog.length} names and descriptions, always in context`);
  console.log(`${wide(sum(catalog))}  skill catalog in all`);
  console.log(
    `${wide(sum(bodies))}  skill bodies, loaded one at a time on demand (not in the total); largest: ` +
      bodies
        .slice(0, 3)
        .map((row) => `${row.name} ${n(row.bytes)}`)
        .join(", "),
  );
  console.log(`\n${wide(total)}  total (instructions + listed tools + skill catalog)`);
}

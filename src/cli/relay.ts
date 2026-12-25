import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  SUPPORTED_PROTOCOL_VERSIONS,
  type CallToolRequest,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import type { Client, Place } from "../engine/client.ts";
import {
  replyPictureBytes,
  type OperationInfo,
  type Reply,
  type Result,
} from "../engine/protocol.ts";
import { CatkitError, errorInfo, type ErrorInfo } from "../shared/errors.ts";
import { nearest } from "../shared/nearest.ts";
import { commandProgram, install } from "./install.ts";
import { doctorOperation, findTools, guideOperation, type LocalOperation } from "./local.ts";
import { resultValue } from "./output.ts";

const instructions =
  "CatKit makes 3D models and asset packs with Blender Python: plan models, build and refine them with scripts, look at the renders, review, and release. Call guide first. find_tools has the tools that aren't listed.";

const tool = (
  name: string,
  description: string,
  properties: Record<string, object>,
  required: string[],
): Tool => ({
  name,
  description,
  inputSchema: { type: "object", properties, required },
});

const findTool: Tool = {
  ...tool(
    "find_tools",
    "Search CatKit's other tools (palettes, references, textures, animation, backups, claims, jobs, paid generation), the helpers its Blender scripts have, and the guide. Exact names, several at once, give those tools' input.",
    {
      query: { type: "string", description: 'Words, or tools\' names: "edit_model review_view".' },
    },
    ["query"],
  ),
  annotations: { readOnlyHint: true, openWorldHint: false },
};
const callTool: Tool = tool(
  "call_tool",
  "Run a CatKit tool that find_tools described.",
  {
    name: { type: "string" },
    input: { type: "object", description: "Its input, as find_tools gives it." },
  },
  ["name", "input"],
);

function asTool({ name, description, inputSchema, annotations }: OperationInfo): Tool {
  // Not read-only is what clients assume, so only the others say anything.
  const { readOnlyHint, ...hints } = annotations;
  return {
    name,
    description,
    inputSchema: inputSchema as Tool["inputSchema"],
    annotations: { ...(readOnlyHint && { readOnlyHint }), ...hints },
  };
}

/** A big tool as the list shows it: its main fields, and no more than the type of the others. */
function brief(operation: OperationInfo): Tool {
  const { listedFields, inputSchema, name } = operation;
  if (!listedFields) return asTool(operation);
  const { properties = {} } = inputSchema;
  const fields = Object.entries(properties) as [string, { type?: string }][];
  const other = fields.find(([field]) => !listedFields.includes(field))?.[0];
  const shown = fields.map(([field, schema]) => [
    field,
    listedFields.includes(field) ? schema : { ...(schema.type && { type: schema.type }) },
  ]);
  return asTool({
    ...operation,
    description: `${operation.description} Fields with no more than a type here have their shape in find_tools { query: "${name}.${other}" }, or all of them in { query: "${name}" }.`,
    inputSchema: { ...inputSchema, properties: Object.fromEntries(shown) },
  });
}

/** The tools a client sees. Those a person decides on are never among them. */
export function listedTools(operations: OperationInfo[], all = false): Tool[] {
  const offered = [guideOperation, ...operations].filter(({ person }) => !person);
  if (all) return [...offered, doctorOperation].map(asTool);
  return [...offered.filter(({ listed }) => listed).map(brief), findTool, callTool];
}

/** What the relay written in Blood says and lists, so that none of it is written twice. */
export function relayFacts(operations: OperationInfo[]) {
  const { version } = install();
  return {
    version,
    protocols: SUPPORTED_PROTOCOL_VERSIONS,
    server: { capabilities: { tools: {} }, serverInfo: { name: "catkit", version }, instructions },
    tools: listedTools(operations),
    allTools: listedTools(operations, true),
    kinds: Object.fromEntries(
      operations.filter(({ person }) => !person).map(({ name, kind }) => [name, kind]),
    ),
  };
}

/** The pictures that fit in a reply, in order, and which of them, counted from 1, stay files. */
function imageParts({ images = [] }: Result) {
  let size = 0;
  const left: number[] = [];
  const parts: CallToolResult["content"] = images.flatMap(({ path, mimeType }, index) => {
    const bytes = fs.readFileSync(path);
    if (size + bytes.length > replyPictureBytes) {
      left.push(index + 1);
      return [];
    }
    size += bytes.length;
    return [{ type: "image" as const, data: bytes.toString("base64"), mimeType }];
  });
  return { parts, left };
}

const failure = (
  error: ErrorInfo,
  more: { jobId?: string; repeat?: true } = {},
): CallToolResult => ({
  isError: true,
  content: [{ type: "text", text: JSON.stringify({ error, ...more }) }],
});

function answer(reply: Reply): CallToolResult {
  const { repeat } = reply;
  const repeated = repeat && { repeat };
  if (!reply.ok)
    return failure(reply.error, { ...(reply.jobId && { jobId: reply.jobId }), ...repeated });
  if ("running" in reply) {
    const { jobId, state, ahead, elapsed, progress } = reply.running;
    const next = `get_job { jobId: "${jobId}" }`;
    const how = { ...(ahead && { ahead }), elapsed, ...(progress && { progress }) };
    const status = { jobId, state, ...how, next, ...repeated };
    return { content: [{ type: "text", text: JSON.stringify(status) }] };
  }
  const { parts, left } = imageParts(reply.result);
  const { warning } = reply.result;
  const tooBig =
    left.length &&
    `Only ${parts.length} of the ${reply.result.images!.length} files in images are in this reply, which can't hold more. Open the others: number ${left.join(", ")}.`;
  const value = resultValue(
    tooBig
      ? { ...reply.result, warning: [warning, tooBig].filter(Boolean).join(" ") }
      : reply.result,
    { repeat },
  );
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? "null");
  return { content: [{ type: "text", text }, ...parts] };
}

export interface RelayOptions {
  operations: OperationInfo[];
  client: Client;
  place: Place;
  allTools?: boolean;
  /** Names every call, instead of the client's own name with a random ending. */
  owner?: string | undefined;
}

/** Answers tool calls. Without a `server`, nobody can be asked about paid work. */
function toolCalls({ operations, client, place, owner }: RelayOptions, server?: Server) {
  const local: LocalOperation[] = [guideOperation, doctorOperation];
  const known = [...local, ...operations].filter(({ person }) => !person);
  const approve = operations.find(({ name }) => name === "approve")!;
  let caller = owner;
  const ownerName = () =>
    (caller ??= `${server?.getClientVersion()?.name ?? "mcp"}-${randomBytes(2).toString("hex")}`);

  const call = async (
    name: string,
    input: Record<string, unknown>,
    askedAt: number,
    signal: AbortSignal,
  ): Promise<CallToolResult> => {
    const operation = known.find((item) => item.name === name);
    if (!operation)
      throw new CatkitError(
        "bad_input",
        `CatKit has no tool ${JSON.stringify(name)}. Nearest: ${nearest(
          name,
          known,
          (item) => item.name,
        )
          .map((item) => item.name)
          .join(", ")}.`,
        "Search them with find_tools.",
      );
    const here = local.find((item) => item === operation);
    if (here) return answer({ ok: true, result: { data: await here.run(input, place) } });
    const request = { input, owner: ownerName(), cwd: process.cwd(), askedAt };
    const reply = await client.call(operation, request);
    const { approvalId, usd, request: wanted, why } = (!reply.ok && reply.error.details) || {};
    if (reply.ok || reply.error.code !== "needs_approval" || !approvalId) return answer(reply);
    // The person answers in their client where it can ask them; no tool setting skips this.
    if (!server?.getClientCapabilities()?.elicitation) return answer(reply);
    const cost = usd === null ? "at the provider's price" : `for about $${Number(usd).toFixed(2)}`;
    const { action } = await server.elicitInput(
      {
        mode: "form",
        message: `CatKit's ${name} is paid work. Run it ${cost}?${why ? ` ${String(why)}` : ""}\n\n${wanted}`,
        requestedSchema: { type: "object", properties: {} },
      },
      { signal },
    );
    const decided = await client.call(approve, {
      ...request,
      input: { id: approvalId, decline: action !== "accept" },
    });
    if (!decided.ok) return answer(decided);
    return answer(await client.call(operation, { ...request, askedAt: Date.now() }));
  };

  return async (
    params: CallToolRequest["params"],
    signal: AbortSignal,
  ): Promise<CallToolResult> => {
    const askedAt = Date.now();
    const { name, arguments: input = {} } = params;
    try {
      if (name === findTool.name)
        return answer({
          ok: true,
          result: { data: findTools(known, String(input.query ?? "")) },
        });
      if (name !== callTool.name) return await call(name, input, askedAt, signal);
      return await call(
        String(input.name),
        // Some clients send nested objects as their JSON text.
        (typeof input.input === "string" ? JSON.parse(input.input) : (input.input ?? {})) as Record<
          string,
          unknown
        >,
        askedAt,
        signal,
      );
    } catch (error) {
      return failure(errorInfo(error));
    }
  };
}

/** Answers one call that needs no engine: the guide, the doctor, a search, or a tool there isn't. */
export const answerHere = (
  options: Omit<RelayOptions, "client">,
  params: CallToolRequest["params"],
): Promise<CallToolResult> => {
  const call = () => Promise.reject(new Error("This call needs the engine."));
  const client = { call, close: () => Promise.resolve() };
  return toolCalls({ ...options, client })(params, new AbortController().signal);
};

/** An MCP server that passes each call on to the engine. */
export function createRelay(options: RelayOptions): Server {
  const server = new Server(
    { name: "catkit", version: install().version },
    { capabilities: { tools: {} }, instructions },
  );
  const handle = toolCalls(options, server);
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: listedTools(options.operations, options.allTools),
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    const result = await handle(params, signal);
    // A package manager removes the version that this process still runs.
    if (result.isError && !fs.existsSync(commandProgram))
      result.content.push({
        type: "text",
        text: "CatKit was updated or moved since this client started it. Restart the client to use the one that is there now.",
      });
    return result;
  });
  return server;
}

/** Serves one MCP client over stdin and stdout until it hangs up. */
export async function serveRelay(options: RelayOptions, transport?: Transport): Promise<void> {
  // Stdout carries the protocol; anything else that prints must stay off it.
  console.log = console.info = console.debug = console.error;
  const server = createRelay(options);
  const ended = new Promise<void>((resolve) => {
    server.onclose = resolve;
    process.stdin.once("end", resolve);
    process.stdin.once("close", resolve);
  });
  await server.connect(transport ?? new StdioServerTransport());
  await ended;
}

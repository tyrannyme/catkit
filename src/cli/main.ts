import fs from "node:fs";
import path from "node:path";
import {
  connectEngine,
  heldLibrary,
  runningEngine,
  stopEngine,
  type Client,
  type Place,
} from "../engine/client.ts";
import { libraryFolder, userDataFolder } from "../engine/library.ts";
import type { OperationInfo, Reply, Result } from "../engine/protocol.ts";
import { leaveAppImageEnvironment } from "../main/app-image.ts";
import { CatkitError, errorInfo, type ErrorInfo } from "../shared/errors.ts";
import { releaseSlug } from "../shared/project-exports.ts";
import { nearest } from "../shared/nearest.ts";
import { flagFor, parseArguments, type Parsed } from "./arguments.ts";
import { findEngine, standaloneEngine } from "./client.ts";
import { groupHelp, help, indented, operationHelp, ownCommands } from "./help.ts";
import { install, keepToCheckout, loadEngine, loadOperations } from "./install.ts";
import {
  doctorOperation,
  findOperations,
  guideOperation,
  openOperation,
  searchGuide,
  setup,
  type Check,
  type LocalOperation,
} from "./local.ts";
import { becomeRelay, relaySetup, smallRelay } from "./small-relay.ts";
import { shellWording, type Wording } from "./wording.ts";
import { exitCode, notPassed, readable, resultValue, stillRunning } from "./output.ts";

type Flags = Parsed["flags"];

const usageError = (message: string, next?: string) => new CatkitError("bad_input", message, next);

function portFrom(given: unknown, flag: string): number {
  const port = Number(given);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw usageError(`--${flag} takes a port number, from 1 to 65535.`);
  return port;
}

function placeFrom(flags: Flags): Place {
  const port = flags["blender-port"] ?? process.env.CATKIT_BLENDER_PORT;
  return {
    library: libraryFolder(typeof flags.library === "string" ? flags.library : undefined),
    userData: userDataFolder(),
    ...(port !== undefined && { blenderPort: portFrom(port, "blender-port") }),
  };
}

const prints = (flags: Flags) =>
  flags.json ? "json" : flags.text || process.stdout.isTTY ? "text" : "json";

function print(value: unknown, flags: Flags): void {
  const text = prints(flags) === "json" ? JSON.stringify(value) : readable(value);
  process.stdout.write(`${text ?? "null"}\n`);
}

/** Says in commands what CatKit's texts say in tool names, once the operations are known. */
let wording: Wording | undefined;

function printError(
  { details, ...error }: ErrorInfo,
  flags: Flags,
  {
    about,
    given,
    ...more
  }: {
    jobId?: string | undefined;
    repeat?: true;
    about?: OperationInfo;
    /** What was asked with: texts of the caller's that the error may name. */
    given?: unknown;
  } = {},
): number {
  const explain = (text: string, about?: OperationInfo) =>
    wording?.explain(text, [given, details, process.cwd()], about) ?? text;
  // Only what is wrong with the input speaks of this operation's own fields.
  const message = explain(error.message, error.code === "bad_input" ? about : undefined);
  const next = error.next && explain(error.next, about);
  if (prints(flags) === "json")
    print(
      { error: { ...error, message, ...(next && { next }), ...(details && { details }) }, ...more },
      flags,
    );
  else {
    const more = details && Object.keys(details).length ? `\n${readable(details)}` : "";
    process.stderr.write(`${message}${more}${next ? `\nNext: ${next}` : ""}\n`);
  }
  return exitCode(error);
}

/** Beside the result, on stderr, so a command that is cut off has said where its work is. */
const note = (text: string) => void process.stderr.write(`${text}\n`);

/** The fields an operation can't do without, as the flags and words that give them. */
function checkGiven({ cli, inputSchema }: OperationInfo, input: Record<string, unknown>): void {
  const { properties = {}, required = [] } = inputSchema;
  const missing = required.filter((field) => input[field] === undefined);
  if (!missing.length) return;
  const named = missing.map((field) => {
    if (field === "packId") return "a pack: --pack NAME, or CATKIT_PACK for all commands";
    const flag = flagFor(field, properties);
    return cli.positional.includes(field) ? `${flag.toUpperCase()} before its flags` : `--${flag}`;
  });
  throw usageError(
    `catkit ${cli.path} needs ${named.join(" and ")}.`,
    `\`catkit ${cli.path} --help\` shows what it takes.`,
  );
}

/** Copies a result's pictures to a folder of the caller's: CatKit clears its own after a day. */
function keepImages(result: Result, folder: string, name: string): Result {
  fs.mkdirSync(folder, { recursive: true });
  const images = (result.images ?? []).map((image, index) => {
    const ending = path.extname(image.path);
    for (let number = index; ; number += 1) {
      const file = path.resolve(folder, `${name}${number ? `-${number + 1}` : ""}${ending}`);
      try {
        fs.copyFileSync(image.path, file, fs.constants.COPYFILE_EXCL);
        return { ...image, path: file };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
  });
  return { ...result, images };
}

/** How many seconds to wait, as the flags say; undefined when they don't. */
function waitFrom(flags: Flags, { kind }: OperationInfo): number | undefined {
  const seconds = flags["no-wait"] ? 0 : flags.wait === undefined ? undefined : Number(flags.wait);
  if (Number.isNaN(seconds)) throw usageError("--wait takes a number of seconds.");
  // What has no job left to lose, such as a list, may have any flags.
  if (flags.standalone && kind !== "read" && seconds !== undefined && seconds < Infinity)
    throw usageError(
      `--standalone runs the engine inside this command, so a job ends with it and ${flags["no-wait"] ? "--no-wait" : "--wait"} could cut it short.`,
      "Leave that flag out, and the command ends when the work is done. Without --standalone, the job goes on by itself.",
    );
  return seconds;
}

/** Runs one operation to its end, or as long as the caller wants to wait. */
async function runOperation(
  operation: OperationInfo,
  { flags, input: given }: Parsed,
  wanted: number | undefined,
  client: Client,
): Promise<number> {
  const owner = (typeof flags.as === "string" && flags.as) || process.env.CATKIT_AGENT || "shell";
  const asksState = operation.name === "job_state";
  const end = Date.now() + (wanted ?? (asksState ? 0 : Infinity)) * 1000;
  const left = () => Math.max(0, Math.ceil((end - Date.now()) / 1000));
  const ask = { owner, cwd: process.cwd() };
  // A job's ID comes back at once, and its progress with each second waited for it.
  const isJob = operation.kind !== "read" && operation.kind !== "write";
  const first = isJob || asksState ? 0 : Math.min(1, left());
  // A saved input may say how long to wait as well, and a flag replaces what it says.
  const replaced =
    wanted !== undefined && "waitSeconds" in (operation.inputSchema.properties ?? {});
  const input = replaced ? { ...given, waitSeconds: first } : given;
  let reply: Reply = await client.call(operation, { ...ask, input, waitSeconds: first });
  if (isJob && left() > 0 && reply.ok && "running" in reply) {
    const { jobId } = reply.running;
    note(
      flags.standalone
        ? `${jobId} started.`
        : `${jobId} started. If this command is cut off, the job goes on: catkit job wait ${jobId}`,
    );
  }
  const repeated = reply.repeat && { repeat: reply.repeat };
  let said = "";
  while (reply.ok && "running" in reply) {
    const { jobId, state, ahead, elapsed, progress } = reply.running;
    if (left() === 0) {
      const how = { ...(ahead && { ahead }), elapsed, ...(progress && { progress }) };
      const next = `catkit job wait ${jobId}`;
      print({ jobId, state, ...how, next, ...repeated }, flags);
      return flags["no-wait"] || asksState ? 0 : stillRunning;
    }
    const now = [progress, ahead && `${ahead} ahead in line`].filter(Boolean).join(", ");
    if (now && now !== said) note(now);
    said = now;
    const next = { input: { jobId, waitSeconds: Math.min(1, left()) }, ...ask };
    reply = await client.call({ name: "get_job", kind: "read" }, next);
  }
  if (!reply.ok)
    return printError(reply.error, flags, {
      jobId: reply.jobId,
      about: operation,
      given,
      ...repeated,
    });
  if (!("result" in reply)) return 1;
  let { result } = reply;
  if (typeof flags.images === "string" && result.images?.length) {
    const subject = operation.cli.positional.map((field) => input[field]).find(Boolean);
    const name = typeof subject === "string" ? subject : operation.cli.path;
    result = keepImages(result, flags.images, releaseSlug(name));
  }
  const { data } = result;
  print(
    resultValue({ ...result, data: wording?.answer(data, given) ?? data }, { ...repeated }),
    flags,
  );
  return result.passed === false ? notPassed : 0;
}

async function runLocal(operation: LocalOperation, { flags, input }: Parsed): Promise<number> {
  const place = placeFrom(flags);
  const data = await operation.run(input, place);
  if (operation === doctorOperation) {
    const { ok, checks } = (wording?.answer(data, place) ?? data) as {
      ok: boolean;
      checks: Check[];
    };
    const line = ({ name, ok, detail, next }: Check): [string, string] => [
      `${ok ? "✓" : "✗"} ${name}`,
      `${detail}${next ? `\n    ${next}` : ""}`,
    ];
    if (prints(flags) === "json") print({ ok, checks }, flags);
    else process.stdout.write(`${indented(checks.map(line))}\n`);
    return ok ? 0 : 5;
  }
  // A guide is text to read, piped or not.
  if (typeof data === "string" && !flags.json)
    process.stdout.write(`${wording?.say(data) ?? data}\n`);
  else print(resultValue({ data } as Result), flags);
  return 0;
}

const engineAt = (place: Place) => connectEngine(() => findEngine(place), install().version);

async function status(place: Place, flags: Flags): Promise<number> {
  const { library } = place;
  const running = await runningEngine(library);
  if (!running) {
    const held = heldLibrary(library);
    if (held) throw held;
    print({ running: false, library }, flags);
    return 0;
  }
  const jobs = await engineAt(place).call(
    { name: "list_jobs", kind: "read" },
    { input: {}, owner: "shell", cwd: process.cwd() },
  );
  const { total = 0, jobs: list = [] } = (jobs.ok && "result" in jobs ? jobs.result.data : {}) as {
    total?: number;
    jobs?: unknown[];
  };
  const { version, pid, blender } = running.health;
  const latest = wording!.answer(list.slice(0, 5));
  print({ running: true, library, version, pid, blender, jobs: { today: total, latest } }, flags);
  return 0;
}

async function stop({ library }: Place, force: boolean, flags: Flags): Promise<number> {
  const running = await runningEngine(library);
  if (!running) {
    const held = heldLibrary(library);
    if (held) throw held;
    print({ stopped: false, note: "No engine was running." }, flags);
    return 0;
  }
  if (!(await stopEngine(running.discovery, !force)))
    throw new CatkitError(
      "busy",
      `The engine has ${running.health.jobs} jobs to finish.`,
      "Wait for them, or stop it with --force: running jobs end unsaved.",
    );
  while (await runningEngine(library)) await new Promise((resolve) => setTimeout(resolve, 50));
  print({ stopped: true }, flags);
  return 0;
}

const agentName = (flags: Flags) =>
  (typeof flags.as === "string" && flags.as) || process.env.CATKIT_AGENT || undefined;

/** For the relay written in Blood: prints the answer to one call that needs no engine. */
async function answerCall(params: string, words: string[]): Promise<number> {
  const { flags } = parseArguments(
    words,
    ownCommands.find(({ cli }) => cli.path === "mcp")!,
  );
  const { answerHere } = await import("./relay.ts");
  const operations = await loadOperations();
  const answer = await answerHere({ operations, place: placeFrom(flags) }, JSON.parse(params));
  process.stdout.write(`${JSON.stringify(answer)}\n`);
  return 0;
}

/** Runs a command that isn't an operation. Its flags have been read and nobody asked for help. */
async function runOwn(command: string, { flags, input }: Parsed): Promise<number> {
  if (command === "version") {
    const { version, root } = install();
    if (flags.json) print({ version, root }, flags);
    else process.stdout.write(`${version}\n`);
    return 0;
  }
  if (command === "daemon") {
    // What the engine starts, Blender above all, must not inherit how it was started itself.
    delete process.env.ELECTRON_RUN_AS_NODE;
    leaveAppImageEnvironment();
    const daemon = await (
      await loadEngine()
    ).runDaemon({
      ...placeFrom(flags),
      ...install(),
      ...(typeof input.idleMinutes === "number" && { idleMs: input.idleMinutes * 60_000 }),
    });
    if (!daemon) return 0;
    process.stderr.write(`CatKit's engine runs as process ${process.pid}.\n`);
    for (const signal of ["SIGINT", "SIGTERM"] as const)
      process.once(signal, () => void daemon.stop());
    await daemon.ended;
    return 0;
  }
  if (command === "blender serve") {
    const port = portFrom(input.port ?? 9877, "port");
    process.env.CATKIT_APP_ROOT ??= install().root;
    return (await loadEngine()).serveBlender(port);
  }
  const small = command === "mcp" && !flags.standalone && smallRelay();
  if (small) {
    const place = placeFrom(flags);
    const options = { allTools: input.allTools === true, owner: agentName(flags) };
    return becomeRelay(small, relaySetup(small, place, options), place);
  }
  if (command === "stop") return stop(placeFrom(flags), input.force === true, flags);
  if (command === "setup") {
    if (typeof input.client !== "string")
      throw usageError("Name a client.", "Such as catkit setup claude, codex or cursor.");
    const library = typeof flags.library === "string" ? flags.library : undefined;
    print(setup(input.client, input.write === true, library), flags);
    return 0;
  }

  const operations = await loadOperations();
  wording = shellWording([guideOperation, doctorOperation, ...operations]);
  if (command === "start" || command === "status") {
    const place = placeFrom(flags);
    if (command === "start") await findEngine(place);
    return status(place, flags);
  }
  if (command === "mcp") {
    const place = placeFrom(flags);
    const client = flags.standalone ? await standaloneEngine(place) : engineAt(place);
    const { serveRelay } = await import("./relay.ts");
    await serveRelay({
      operations,
      client,
      place,
      allTools: input.allTools === true,
      owner: agentName(flags),
    });
    await client.close();
    return 0;
  }
  const { say } = wording;
  const asked = ((input.words ?? []) as string[]).join(" ");
  const { helpers, guide } = searchGuide(asked);
  const found = {
    commands: findOperations(operations, asked).map(({ cli, summary }) => ({
      command: `catkit ${cli.path}`,
      summary: say(summary),
    })),
    ...(helpers.length && {
      helpers: helpers.map((item) => ({ ...item, about: say(item.about) })),
    }),
    ...(guide.length && {
      guide: guide.map(({ topic, about }) => ({
        command: `catkit guide ${topic}`,
        about: say(about),
      })),
    }),
  };
  print(found, flags);
  return 0;
}

const asksHelp = (word = "") => ["help", "--help", "-h"].includes(word);

/** Finds the command that the words start with, and runs it or shows its help. */
async function main(words: string[]): Promise<number> {
  const [first = "", second] = words;
  // `help model build` is `model build --help`.
  if (asksHelp(first) && second && !second.startsWith("-"))
    return main([...words.slice(1), "--help"]);
  if (!first || asksHelp(first)) {
    process.stdout.write(`${help(await loadOperations())}\n`);
    return 0;
  }
  if (first === "--version" || first === "-v") return main(["version", ...words.slice(1)]);
  if (first.startsWith("-"))
    throw usageError(
      `Flags go after the command, and ${JSON.stringify(first)} comes before it.`,
      "Write `catkit pack list --text`, for example. `catkit --help` lists the commands and flags.",
    );
  if (first === "mcp" && second === "--answer") return answerCall(words[2]!, words.slice(3));
  const own = ownCommands.find(({ cli: { path } }) =>
    path === "tool"
      ? first === "tool" && (!second || asksHelp(second))
      : path.split(" ").every((word, at) => words[at] === word),
  );
  if (own) {
    const parsed = parseArguments(words.slice(own.cli.path.split(" ").length), own);
    if (!parsed.flags.help && own.cli.path !== "tool") return runOwn(own.cli.path, parsed);
    const wording = shellWording(await loadOperations());
    process.stdout.write(`${operationHelp(own, wording)}\n`);
    return 0;
  }

  const operations = await loadOperations();
  wording = shellWording([guideOperation, doctorOperation, ...operations]);
  const locals = [guideOperation, doctorOperation, openOperation];
  const local = locals.find(({ cli }) => cli.path === first);
  if (local) {
    const parsed = parseArguments(words.slice(1), local);
    if (parsed.flags.help) process.stdout.write(`${operationHelp(local, wording)}\n`);
    return parsed.flags.help ? 0 : runLocal(local, parsed);
  }

  // The longest command that the words start with: "model build" before "model".
  const named =
    first === "tool"
      ? operations.find(({ name }) => name === second)
      : operations
          .filter(({ cli }) => cli.path.split(" ").every((word, at) => words[at] === word))
          .sort((a, b) => b.cli.path.length - a.cli.path.length)[0];
  if (named) {
    const parsed = parseArguments(
      words.slice(first === "tool" ? 2 : named.cli.path.split(" ").length),
      named,
    );
    if (parsed.flags.help) {
      process.stdout.write(`${operationHelp(named, wording)}\n`);
      return 0;
    }
    checkGiven(named, parsed.input);
    const wait = waitFrom(parsed.flags, named);
    const place = placeFrom(parsed.flags);
    const client = parsed.flags.standalone ? await standaloneEngine(place) : engineAt(place);
    try {
      return await runOperation(named, parsed, wait, client);
    } finally {
      await client.close();
    }
  }
  const paths = [...operations, ...ownCommands, ...locals].map(({ cli }) => cli.path);
  const group = paths.some((item) => item.startsWith(`${first} `));
  if (group && (!second || second.startsWith("-"))) {
    if (second && !words.includes("--help") && !words.includes("-h"))
      throw usageError(
        `catkit ${first} needs a command before its flags.`,
        `\`catkit ${first} --help\` lists them.`,
      );
    process.stdout.write(`${groupHelp(first, [...operations, ...ownCommands])}\n`);
    return 0;
  }
  const wanted =
    first === "tool"
      ? (second ?? "")
      : words
          .slice(0, 2)
          .filter((word) => !word.startsWith("-"))
          .join(" ");
  // A tool's exact name, as in "model claim", is a better clue than spelling.
  const exact = operations.find(({ name }) => name === (group ? second : first));
  if (exact)
    throw usageError(
      `There is no command ${JSON.stringify(wanted)}. Try \`catkit ${exact.cli.path}\`.`,
      `\`catkit ${exact.cli.path} --help\` shows what it takes.`,
    );
  const names = first === "tool" ? operations.map(({ name }) => name) : paths;
  throw usageError(
    `There is no command ${JSON.stringify(wanted)}. Nearest: ${nearest(
      wanted,
      names,
      (item) => item,
    )
      .slice(0, 3)
      .join(", ")}.`,
    "`catkit --help` lists them all; `catkit tools WORDS` searches.",
  );
}

// What couldn't be written is reported at the end, once everything else is done.
process.stdout.on("error", () => undefined);
const words = process.argv.slice(2);
try {
  keepToCheckout();
  process.exitCode = await main([...words]);
} catch (error) {
  const flags: Flags = {
    ...(words.includes("--json") && { json: true }),
    ...(words.includes("--text") && { text: true }),
  };
  // The first two words are the command, or the name of a tool.
  process.exitCode = printError(errorInfo(error), flags, { given: words.slice(2) });
}
// Pipes may still hold output; everything else is done.
process.stdout.write("", () => {
  const lost = process.stdout.errored as NodeJS.ErrnoException | null;
  // A reader such as `head` hangs up once it has what it wanted.
  const failed = lost && lost.code !== "EPIPE" && lost.code !== "EOF";
  if (failed) process.stderr.write(`The output couldn't be written: ${lost.message}\n`);
  process.stderr.write("", () => process.exit(failed ? 1 : process.exitCode));
});

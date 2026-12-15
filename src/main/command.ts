import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** An install's `catkit` program, in a checkout or beside the packaged app's files. */
export function commandIn(root: string): string {
  const source = path.join(root, "src", "cli", "main.ts");
  return fs.existsSync(source) ? source : path.join(root, "cli", "catkit.mjs");
}

/** How to run the install's own `catkit`: with Node, or with Electron standing in for it. */
export function commandLine(root: string, words: string[]) {
  return {
    program: process.execPath,
    args: [commandIn(root), ...words],
    env: {
      ...process.env,
      ...(process.versions.electron && { ELECTRON_RUN_AS_NODE: "1" }),
    },
  };
}

/** The words of a `catkit` command the app was started with; undefined when it was opened as an app. */
export function commandWords(argv: string[], isDefaultApp = false): string[] | undefined {
  // Electron run on a checkout takes its folder first.
  const words = argv.slice(isDefaultApp ? 2 : 1);
  // An AppImage puts this first where the system can't sandbox.
  if (words[0] === "--no-sandbox") words.shift();
  return /^([a-z]|-[hv]$|--(help|version)$)/.test(words[0] ?? "") ? words : undefined;
}

/**
 * Becomes the install's `catkit`, with the same process, terminal and exit code. Windows
 * can't replace a process, so there this one waits for it.
 */
export function becomeCommand(root: string, words: string[]): void {
  const { program, args, env } = commandLine(root, words);
  if (process.platform !== "win32") process.execve!(program, [program, ...args], env);
  const child = spawn(program, args, { stdio: "inherit", env });
  child.once("error", (error) => {
    console.error(error.message);
    process.exit(1);
  });
  child.once("exit", (code) => process.exit(code ?? 1));
}

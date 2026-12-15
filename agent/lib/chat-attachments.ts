import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { defineSandboxProvider, type SandboxConnection } from "eve/sandbox/provider";
import { userFolder } from "./provider-settings.ts";

/** Where Eve's paths start, whatever folder holds the files. */
const workspace = "/workspace";

/** One conversation's files, in the data folder: the app's own folder can be read-only. */
export function attachmentsFolder(sessionId: string): string {
  const folder = userFolder();
  if (!folder) throw new Error("Start the agent through CatKit, which has the data folder.");
  return path.join(folder, "chat-attachments", encodeURIComponent(sessionId));
}

function connect(folder: string): SandboxConnection {
  const fileAt = (given: string) => {
    const inside = path.posix.relative(workspace, given);
    if (inside.split("/").includes("..")) throw new Error(`${given} is outside the attachments.`);
    return path.join(folder, inside);
  };
  return {
    workspaceRoot: workspace,
    spawn: async () => {
      throw new Error("CatKit's agent has no shell.");
    },
    readFile: ({ path: file, signal }) =>
      readFile(fileAt(file), { signal }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      }),
    writeFiles: async ({ files, signal }) => {
      for (const { path: file, content } of files) {
        const target = fileAt(file);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, content, { signal });
      }
    },
    removePath: ({ path: file, force = false, recursive = false }) =>
      rm(fileAt(file), { force, recursive }),
    stop: async () => {},
  };
}

/**
 * Keeps the pictures a conversation holds, which its history only refers to. Eve asks a
 * sandbox for that; CatKit's agent has no shell or files of its own, so this one is just a
 * folder, with nothing to install or prepare.
 */
export const ChatAttachments = defineSandboxProvider({
  name: "catkit-attachments",
  environment: () => ({
    prepare: async () => ({}),
    start: async ({ session }) => ({
      connection: connect(attachmentsFolder(session.id)),
      state: {},
    }),
    resume: async ({ session }) => connect(attachmentsFolder(session.id)),
    onSessionEnd: ({ session }) =>
      rm(attachmentsFolder(session.id), { recursive: true, force: true }),
  }),
});

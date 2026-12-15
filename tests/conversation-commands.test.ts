import assert from "node:assert/strict";
import { test } from "node:test";
import { byRecentActivity } from "../src/shared/chat-threads.ts";
import { searchCommands } from "../src/renderer/command-index.ts";
import {
  conversationCommands,
  recentConversations,
  runnerIsIdle,
  type CommandThread,
  type ConversationSource,
} from "../src/renderer/conversation-commands.ts";
import type { ConversationStatus } from "../src/renderer/conversation-registry.ts";

const thread = (
  id: string,
  title: string,
  lastMessageAt: string,
  extra: Partial<CommandThread> = {},
): CommandThread => ({
  id,
  title,
  scope: { kind: "pack" },
  createdAt: "2026-01-01T00:00:00.000Z",
  chat: [{ id: `${id}-m`, role: "user", text: "Hi", createdAt: lastMessageAt }],
  ...extra,
});

const status = (
  packId: string,
  threadId: string,
  state: ConversationStatus["state"],
  title = "",
  packName = "Other",
): ConversationStatus => ({ packId, threadId, packName, title, state, approvals: 0 });

function source(overrides: Partial<ConversationSource> = {}): {
  source: ConversationSource;
  calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    source: {
      packId: "pack",
      threads: [],
      activeThreadId: "a",
      activeHasMessages: true,
      canEditActive: true,
      itemNames: new Map([["gold", "Gold Coin"]]),
      statuses: [],
      open: (packId, threadId) => calls.push(`open ${packId}:${threadId}`),
      restoreAndOpen: (threadId) => calls.push(`restore ${threadId}`),
      create: (scope) => calls.push(`create ${JSON.stringify(scope)}`),
      rename: () => calls.push("rename"),
      archive: () => calls.push("archive"),
      regenerateTitle: () => calls.push("regenerate"),
      ...overrides,
    },
  };
}

test("conversations sort by their last message, the later one winning a tie", () => {
  const sorted = byRecentActivity([
    thread("old", "Old", "2026-11-01T10:00:00.000Z"),
    thread("new", "New", "2026-11-03T10:00:00.000Z"),
    thread("tie-a", "Tie A", "2026-11-02T10:00:00.000Z"),
    thread("tie-b", "Tie B", "2026-11-02T10:00:00.000Z"),
  ]);
  assert.deepEqual(
    sorted.map((item) => item.id),
    ["new", "tie-b", "tie-a", "old"],
  );
});

test("with nothing typed Ctrl K lists the five most recently updated, not archived ones", () => {
  const threads = [
    thread("a", "Golems", "2026-11-01T01:00:00.000Z"),
    ...[2, 3, 4, 5, 6, 7].map((day) =>
      thread(`t${day}`, `Chat ${day}`, `2026-11-0${day}T01:00:00.000Z`),
    ),
    thread("archived", "Archived idea", "2026-11-09T01:00:00.000Z", {
      archivedAt: "2026-11-09T02:00:00.000Z",
    }),
  ];
  const { source: built } = source({ threads });
  const groups = searchCommands(conversationCommands(built), "");
  const listed = groups.find((group) => group.group === "Conversations")!.commands;
  assert.equal(listed.length, recentConversations);
  assert.deepEqual(
    listed.map((item) => item.label),
    ["Chat 7", "Chat 6", "Chat 5", "Chat 4", "Chat 3"],
  );
});

test("typing searches every conversation of the pack, archived ones included", () => {
  const threads = [
    thread("a", "Golems", "2026-11-01T01:00:00.000Z"),
    thread("b", "Magic props", "2026-11-02T01:00:00.000Z"),
    thread("old", "Old golem sketches", "2026-10-01T01:00:00.000Z", {
      archivedAt: "2026-10-02T01:00:00.000Z",
    }),
  ];
  const { source: built, calls } = source({ threads, activeThreadId: "b" });
  const found = searchCommands(conversationCommands(built), "golem").find(
    (group) => group.group === "Conversations",
  )!.commands;
  assert.deepEqual(
    found.map((item) => item.label),
    ["Golems", "Old golem sketches"],
  );
  assert.equal(found[1]!.detail, "Pack · archived");
  found[1]!.run();
  found[0]!.run();
  assert.deepEqual(calls, ["restore old", "open pack:a"]);
});

test("rows say what the conversation is about and what it is doing", () => {
  const threads = [
    thread("a", "Coin", "2026-11-03T01:00:00.000Z", { scope: { kind: "model", itemId: "gold" } }),
    thread("b", "Build golems", "2026-11-02T01:00:00.000Z"),
    thread("c", "Quiet", "2026-11-01T01:00:00.000Z"),
  ];
  const running = status("pack", "b", "running");
  const { source: built, calls } = source({
    threads,
    activeThreadId: "a",
    statuses: [running, status("pack", "c", "idle")],
  });
  const rows = conversationCommands(built).filter((item) => item.group === "Conversations");
  assert.deepEqual(
    rows.map((item) => item.detail),
    ["Model · Gold Coin · open", "Pack · Running", "Pack"],
  );
  assert.equal(rows[1]!.status, running);
  assert.equal(rows[2]!.status, undefined);
  // Typing the state finds it.
  assert.deepEqual(
    searchCommands(conversationCommands(built), "running")
      .find((group) => group.group === "Conversations")!
      .commands.map((item) => item.label),
    ["Build golems"],
  );
  rows[0]!.run();
  rows[1]!.run();
  assert.deepEqual(calls, ["open pack:b"]);
});

test("other packs add only conversations that are running or waiting", () => {
  const { source: built, calls } = source({
    threads: [thread("a", "Here", "2026-11-01T01:00:00.000Z")],
    statuses: [
      status("other", "r", "running", "Build rocks"),
      status("other", "w", "approval", "Needs a yes"),
      status("other", "f", "finished", "Done"),
      status("other", "x", "failed", "Broke"),
    ],
  });
  const rows = conversationCommands(built).filter((item) => item.group === "Conversations");
  assert.deepEqual(
    rows.map((item) => [item.label, item.detail]),
    [
      ["Here", "Pack · open"],
      ["Build rocks", "Other · Running"],
      ["Needs a yes", "Other · Waiting for approval"],
    ],
  );
  rows[1]!.run();
  assert.deepEqual(calls, ["open other:r"]);
  // They are listed before typing too.
  assert.equal(
    searchCommands(conversationCommands(built), "")
      .find((group) => group.group === "Conversations")!
      .commands.some((item) => item.label === "Build rocks"),
    true,
  );
});

test("conversation actions follow the open conversation, as the chat's menu does", () => {
  const two = [
    thread("a", "One", "2026-11-02T01:00:00.000Z"),
    thread("b", "Two", "2026-11-01T01:00:00.000Z"),
  ];
  const labels = (overrides: Partial<ConversationSource>) =>
    conversationCommands(source({ threads: two, ...overrides }).source)
      .filter((item) => item.group === "Actions")
      .map((item) => item.label);

  assert.deepEqual(
    labels({
      selectedModel: { id: "gold", name: "Gold Coin" },
      selectedScene: { id: "s1", name: "Playground" },
    }),
    [
      "New conversation · Whole pack",
      "New conversation · Model · Gold Coin",
      "New conversation · Scene · Playground",
      "Rename conversation…",
      "Regenerate title",
      "Archive conversation",
    ],
  );
  // Nothing to regenerate from, and one conversation left to keep.
  assert.deepEqual(labels({ activeHasMessages: false, threads: [two[0]!] }), [
    "New conversation · Whole pack",
    "Rename conversation…",
  ]);
  // A turn in progress is finished or stopped before archiving.
  assert.equal(
    labels({ statuses: [status("pack", "a", "running")] }).includes("Archive conversation"),
    false,
  );
});

test("New conversation runs with the scope it names", () => {
  const { source: built, calls } = source({
    threads: [thread("a", "One", "2026-11-02T01:00:00.000Z")],
    selectedModel: { id: "gold", name: "Gold Coin" },
  });
  for (const item of conversationCommands(built))
    if (item.label.startsWith("New conversation")) item.run();
  assert.deepEqual(calls, ['create {"kind":"pack"}', 'create {"kind":"model","itemId":"gold"}']);
});

test("a conversation without messages sorts by when it began, and updatedAt is ignored", () => {
  const sorted = byRecentActivity([
    // Reopened and its usage replayed: updatedAt is newest, its last message is old.
    {
      ...thread("long", "Long", "2026-11-01T10:00:00.000Z"),
      updatedAt: "2026-11-09T10:00:00.000Z",
    },
    thread("said", "Said", "2026-11-03T10:00:00.000Z"),
    thread("empty", "Empty", "", { chat: [], createdAt: "2026-11-05T10:00:00.000Z" }),
  ]);
  assert.deepEqual(
    sorted.map((item) => item.id),
    ["empty", "said", "long"],
  );
});

test("Rename and Regenerate title wait for the open conversation's runner", () => {
  const ids = (overrides: Partial<ConversationSource>) =>
    conversationCommands(
      source({ threads: [thread("a", "One", "2026-11-01T01:00:00.000Z")], ...overrides }).source,
    ).map((command) => command.id);
  assert.ok(ids({}).includes("rename-conversation"));
  assert.ok(ids({}).includes("regenerate-title"));
  const waiting = ids({ canEditActive: false });
  assert.ok(!waiting.includes("rename-conversation"));
  assert.ok(!waiting.includes("regenerate-title"));
  assert.ok(!ids({ activeHasMessages: false }).includes("regenerate-title"));
});

test("New reuses an empty conversation only while its runner is idle", () => {
  const idle = { working: false, awaitingAnswer: false, queue: { queued: [] } };
  assert.equal(runnerIsIdle(idle), true);
  assert.equal(runnerIsIdle(null), false);
  assert.equal(runnerIsIdle({ ...idle, working: true }), false);
  assert.equal(runnerIsIdle({ ...idle, awaitingAnswer: true }), false);
  assert.equal(runnerIsIdle({ ...idle, queue: { queued: [{}] } }), false);
});

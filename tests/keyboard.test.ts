import assert from "node:assert/strict";
import { test } from "node:test";
import { nextRegion } from "../src/renderer/panel-focus.ts";
import { commandScore, searchCommands, type Command } from "../src/renderer/command-index.ts";

test("F6 cycles the panels on screen and wraps; Shift F6 goes back", () => {
  const all = ["app-bar", "inspector", "viewport", "assets", "chat"] as const;
  assert.equal(nextRegion(all, "viewport"), "assets");
  assert.equal(nextRegion(all, "chat"), "app-bar");
  assert.equal(nextRegion(all, "app-bar", true), "chat");
  assert.equal(nextRegion(all, null), "app-bar");
  assert.equal(nextRegion(all, null, true), "chat");
  // A folded inspector is skipped.
  assert.equal(nextRegion(["app-bar", "viewport", "assets", "chat"], "app-bar"), "viewport");
  assert.equal(nextRegion([], null), null);
});

const command = (group: Command["group"], label: string, extra: Partial<Command> = {}) =>
  ({ id: label, group, label, run() {}, ...extra }) as Command;

test("command search ranks label starts, then word starts, then anywhere", () => {
  assert.equal(commandScore(command("Actions", "Frame selection"), "frame"), 3);
  assert.equal(commandScore(command("Models", "Side Door Frame"), "frame"), 2);
  assert.equal(commandScore(command("Actions", "Reframe"), "frame"), 1);
  assert.equal(
    commandScore(command("Actions", "Capture", { keywords: ["screenshot"] }), "screens"),
    1,
  );
  assert.equal(commandScore(command("Actions", "Capture"), "frame"), 0);
  assert.equal(
    commandScore(command("Scenes", "Evening — Carpenter Workshop"), "carpenter work"),
    2,
  );
  assert.equal(commandScore(command("Scenes", "Evening — Carpenter Workshop"), "carpenter lab"), 0);
});

test("results group as actions, models, scenes, packs and settings, best first", () => {
  const results = searchCommands(
    [
      command("Models", "Corner Column"),
      command("Models", "Side Door Frame"),
      command("Actions", "Frame all"),
      command("Actions", "Frame selection"),
      command("Settings", "Appearance"),
    ],
    "frame",
  );
  assert.deepEqual(
    results.map(({ group, commands }) => [group, commands.map((item) => item.label)]),
    [
      ["Actions", ["Frame all", "Frame selection"]],
      ["Models", ["Side Door Frame"]],
    ],
  );
  assert.equal(searchCommands([command("Actions", "A")], "", 6)[0]!.commands.length, 1);
});

test("a group past its limit counts what it leaves out, and opens in full when expanded", () => {
  const trees = Array.from({ length: 30 }, (_, index) => command("Models", `Tree ${index + 1}`));
  const commands = [...trees, command("Actions", "Frame all")];
  const [models] = searchCommands(commands, "tree");
  assert.equal(models!.group, "Models");
  assert.deepEqual(
    models!.commands.map((item) => item.label),
    ["Tree 1", "Tree 2", "Tree 3", "Tree 4", "Tree 5", "Tree 6"],
  );
  assert.equal(models!.more, 24);
  const [all] = searchCommands(commands, "tree", 6, new Set(["Models"]));
  assert.equal(all!.commands.length, 30);
  assert.equal(all!.more, 0);
  // A group within its limit has nothing more, and other groups keep theirs.
  const results = searchCommands(commands, "", 6, new Set(["Actions"]));
  assert.deepEqual(
    results.map(({ group, commands, more }) => [group, commands.length, more]),
    [
      ["Actions", 1, 0],
      ["Models", 6, 24],
    ],
  );
});

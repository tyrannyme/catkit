# CatKit over MCP

`catkit mcp` gives any MCP client CatKit's tools over stdio. Only connect clients you trust.
They can run Blender Python with your permissions. Check scripts and shared modules before
rebuilding someone else’s pack.

```sh
catkit setup claude          # prints the command and the entry for Claude Code
catkit setup claude --write  # adds it to .mcp.json in this folder
catkit setup cursor --write  # the same for .cursor/mcp.json
catkit setup codex           # prints the entry for ~/.codex/config.toml
```

The installed app does this too: `./CatKit-x86_64.AppImage setup claude --write`, or `catkit.cmd` in
the app's `resources\bin` folder on Windows. The entry names the install you ran it from:

- **Installed with pnpm or npm:** the `catkit` on your PATH, by its full path. It follows updates of
  CatKit and runs the Node on the client's PATH.
- **AppImage or Windows app:** the app, which updates in place and needs no Node. If you move the
  AppImage, run setup again.
- **A checkout, a ZIP or `pnpm dlx`:** that copy by its full path. Run setup again if the copy or,
  without the app, Node moves.

The entry holds paths of your computer, so others who share the project need their own: keep
`.mcp.json` and `.cursor/mcp.json` out of Git, or write `catkit` as the `command` and `["mcp"]` as
its `args` by hand.

Any other client takes the same entry: the command that runs `catkit`, with `mcp` as its
argument. Add `--library FOLDER` to keep a project's packs in its own folder, `--as NAME` to name
the client in claims, and `--all-tools` for a client that should see every tool at once. Without
`--as` a client has a new name each time it starts, so claims from before are no longer its own.

## Tools

The list holds the two dozen tools that most work needs, about 7,000 tokens. `find_tools` searches
the others by what they do, or describes them by name, several at once, and `call_tool` runs them. A
field too big to show has a name of its own, such as `arrange_playground.environment`. It also finds
Blender helpers, skills and guide pages. `guide` explains how to
work and holds the skills; the server's instructions send the agent there first.

- Wherever a tool asks for an ID, a name does.
- Wherever a tool takes a script in `code`, `@crate.py` is a file: by its whole path, or from the
  folder the client started CatKit in.
- A build's result carries its render as an image, and its path under `images`. Pictures that
  would take a result past 6 MB stay files, and `warning` says which.
- Errors are JSON with a `code`, a `message` and often `next`, what to do about it.
- A call waits up to 45 seconds. Work that takes longer goes on as a job: the result is a `jobId`,
  and `get_job` waits for what the call would have returned. `job_state` says at once how it stands.
- A call with a `requestId` in its input is done once, whichever client sends it again: see
  [Working together](../guide/together.md).
- The tools carry annotations: what only reads, what reaches the internet, what may overwrite.

## What stays with you

- **Paid work.** Reference images and Tripo models ask you first, with the price, in the client's
  own dialog. A client without dialogs gets an approval ID, and you allow it with
  `catkit approve ID`. `paid.mode` `allow` lets what
  [fits in your daily limit](cli.md#settings-reviews-and-money) run without asking.
- **Reviews, if you want them.** With `review.by` set to `person`, models wait for
  `catkit review approve ID`. See [the settings](cli.md#settings-reviews-and-money).
- MCP omits approval and settings tools. An agent with shell access can still run those commands as you.

## Troubleshooting

- If the client can't start CatKit, run the entry's command in a shell. When that works, the client has
  another PATH, without Node: start it from a shell, or make the entry with the installed app.
- `catkit doctor` checks Node, Blender, the browser that draws scenes and clips, the library and the
  engine, and Godot, which only the optional pack check needs.
- The engine starts with the first call, not with the client, and outlives both. After an update,
  restart the client: until then it runs the CatKit it started, which the update may have removed.
  On Windows, close CatKit's clients before you update, or the old version can stay behind.
- In a sandbox that blocks local connections, add `--standalone` to the arguments. Then this client
  has the library for itself.

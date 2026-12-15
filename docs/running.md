# Running CatKit

For development and tests, use Node.js 24.x from 24.15.0 onward or Node.js 26 or newer,
with the pnpm version in `package.json`. Blender 4.5 and Godot 4.7.2 are optional.

```sh
pnpm install
pnpm dev
```

Wait for `[catkit] Agent ready.` The first launch creates a sample pack. Chat uses the Codex
login in `~/.codex`, or an Anthropic key, an OpenCode Go key or
[your own model server](providers.md#your-own-model-server) from **Settings → Connections**;
OpenRouter images and Tripo models need keys of their own there.

`node bin/catkit.mjs` is the checkout's [`catkit` command](cli.md). It draws scenes and clips in the
open app, or without one in a browser, which needs `pnpm build:page` first
([more](headless-renderer.md)).

## Windows

Use PowerShell. The Electron app and Eve run natively, without WSL. The Codex login is in
`$env:USERPROFILE\.codex`.

The Windows Blender installer does not add Blender to PATH. CatKit finds it
under Program Files, or uses `CATKIT_BLENDER`. Pack checks require
[Godot 4.7.2](https://github.com/godotengine/godot-builds/releases/tag/4.7.2-stable).
Point to the console executable for Godot. Paths containing spaces are supported:

```powershell
$env:CATKIT_BLENDER = 'C:\Tools\blender-4.5.13-windows-x64\blender.exe'
$env:CATKIT_GODOT = 'C:\Tools\Godot_v4.7.2-stable_win64_console.exe'
```

Pack checks use temporary Windows application data; quitting CatKit stops the Eve process
tree it owns, and the engine unless it has work. [CI on Windows](../.github/workflows/blender.yml) runs the test suite with pinned
Blender, Godot and geometry generators, and rejects skipped tests.

## Blender

Install Blender 4.5 or newer. CatKit's [engine](cli.md#the-engine) starts its own when there is
something to build, with factory settings and no window, add-on or fixed port, so each checkout has
one to itself. To use one that already runs, start CatKit with its port:

```sh
node bin/catkit.mjs blender serve --port 9877
CATKIT_BLENDER_PORT=9877 pnpm dev
```

Blender, the browser that draws scenes and Godot run at low priority, so whatever else you do on
the computer goes first. Pictures still use the graphics card.

[How CatKit drives Blender](blender.md) has the details. `python3
scripts/install_blender_extra_mesh.py` installs the optional
[geometry generators](modeling.md#optional-blender-generators).

On a machine without a GPU, set `CATKIT_CPU_PREVIEW=fast` for whatever starts the engine: the app,
or the first command (`catkit stop` ends one that runs already):

```sh
CATKIT_CPU_PREVIEW=fast pnpm dev
```

Fast CPU previews let Cycles use all available threads and a smaller sampling map
for the studio sky. Ordinary denoised views, including review panels, use eight
samples and fast prefiltering. Output dimensions stay the same. Thin edges and
glossy highlights can look rougher. Portraits keep 32 samples and wireframes keep 96.
Builds without Open Image Denoise keep the full sample count and may look
grainier. Unset, CPU renders use full quality and at most four threads. GPU renders are
unchanged.

## Data and several checkouts

Development runs keep their data in `.catkit-data/` (gitignored), so several git worktrees
can run CatKit at once. Each checkout has its own packs, agent token, `agent.log` and ports. A
new checkout copies `providers.json` and `profile.json` from the installed app's data
directory, if there is one, on first launch. The installed app keeps its data in Electron's
user data directory for CatKit (`~/.config/CatKit` on Linux, `%APPDATA%\CatKit` on Windows).

Set `CATKIT_USER_DATA` to use another directory. One app at a time has a directory: starting a
second one brings the first up and ends. If the first was closing, an installed app opens again.

Eve and the playground bridge take free loopback ports, saved in
`.catkit-data/ports.json` so later launches reuse them. Electron's CDP port is
also chosen freely and written by Chromium to `.catkit-data/DevToolsActivePort`, for browser
automation to attach to.

Exports open a native save dialog, which browser automation can't drive. Set
`CATKIT_SAVE_DIR` when starting a development build, and release builds and
backups save into that folder under their default file names
instead, replacing earlier files of the same name. Packaged builds always ask:

```sh
CATKIT_SAVE_DIR=/tmp/catkit-exports pnpm dev
```

`CATKIT_START_HIDDEN=1` keeps the window hidden and unfocusable while it paints on the desktop
GPU, for startup measurements and automation, in development and packaged builds. The terminal
prints `[catkit] Window ready (hidden).` at Electron's `ready-to-show` event.

## Tests

`pnpm test` and `pnpm typecheck` run locally without keys. The Blender integration tests use a
headless process of their own; set `CATKIT_TEST_BLENDER` if `blender` is not on PATH. They skip
when Blender is unavailable. `pnpm check` runs the formatting, lint, version and type checks.

## Packaging

`pnpm package` builds the app into `out/`, and `pnpm make` also creates what a release holds.
[Packages, updates and publishing](packaging.md) covers both.

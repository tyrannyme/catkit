# Agent guidance

CatKit is an Electron app where a person and their agents make 3D asset packs. `src/` is
the app (main, preload, renderer, shared), the shared engine (`src/engine`) and the `catkit`
command (`src/cli`), `relay/` the small `catkit mcp` in Blood, `agent/` the Eve agent with its
tools and skills, `guide/` what outside
agents read, `scripts/` the Blender and Godot helpers and the developer
commands. Read `README.md` first, then only the file in `docs/` for the area you are changing
(the README lists them), and `DESIGN.md` before UI work.

## Tooling

- Run `pnpm install` if `node_modules` is missing. Use the installed tooling and the
  `package.json` scripts; don't use `npx`, `pnpm dlx` or other download-and-run commands.
- Checks: `pnpm typecheck`, `pnpm test`, `pnpm lint` and `pnpm exec oxfmt --check` on the
  files you changed. `pnpm check` runs everything but the tests.
- Linting is oxlint and formatting is oxfmt. Format only the files you touched.
- Dependency versions are exact.
- Controls are shadcn components on Base UI (`src/renderer/components/ui`), never Radix.
- Text in the app, the prompts and the docs is for any user: "you" or "the user", "they".
- Comments explain what the code can't say by itself, as it is now, not its history.

## Principles

- The core path needs no account, key, login or paid provider. Creating packs, importing
  models, arranging scenes, rendering and exporting all work offline.
- Don't add a gate, confirmation or limit that guards nothing.
- Nothing paid runs without the person's approval, and nothing the agent does is
  irreversible: every change saves a version or can be undone.

## Design for big packs

Packs reach hundreds of models, dozens of modules and notes, scenes of 500 objects or more
and a dozen conversations at once. What works on the sample pack can fail there:

- A tool that takes one model per call means hundreds of calls to sort or plan a pack.
- Every object of a large scene read whole is about 70K tokens, and an index resent with
  every read of one item fills the context before any work begins. Fixing one tool's output
  doesn't fix another that returns the same data; check them all.
- A Blender job that carries every pack module, or a review that gets every reference, grows
  until it hits a limit.
- Chromium allows six connections per host, so six streaming conversations can starve the
  window.

So for any tool, route, window state or job you add or change:

- Ask what it grows with: models, revisions, modules, scenes, objects, references,
  notes, captures, conversations.
- Keep what goes into the agent's context bounded. Summarise past a size and let the
  agent filter or page for detail; never return a whole pack or scene.
- Give work the agent does across many items a bulk form, and keep its results short.
- Send a job, a review or a request only what it needs, not everything that might help.
- Measure: run it on a pack or fixture with hundreds of items and look at the real output
  size and time.
- Define CatKit tools with `defineTool` from `agent/lib/define-tool.ts`, never from
  `eve/tools`: it withholds any result over 100K characters, so a missed case costs
  one call instead of a flooded context. Add each tool's heaviest read to
  `tests/tool-scale.test.ts`, which runs them on a large pack.
- Every model call resends every non-deferred tool's description and schema. Mark a tool
  `deferred: true` when conversations rarely need it; the agent finds it with `eve__search`.
  Keep the schemas of the tools that stay listed short. `pnpm eval:context` prints the sizes.
  The search shows a tool's description whole but cuts each field's at 120 characters, so what
  an agent must know to call a deferred tool goes in its description.
- A conversation that compacts within 10 model calls of starting or of its last
  compaction stops with a "Chain compaction" error (`agent/lib/compaction-guard.ts`).
  That error is a bug report: find what flooded the context and fix it.
- Change model-facing text (instructions, tool descriptions, skills) with a tool-use eval that
  fails before and passes after. See [Agent evaluation](docs/agent-evaluation.md).

## Running CatKit

Other checkouts may be running CatKit at the same time. Work only in your own; each keeps
its data, agent token and ports in its own `.catkit-data/` (gitignored).

- `pnpm dev` starts the app. Wait for `[catkit] Agent ready.` `node bin/catkit.mjs` is this
  checkout's command, on the same packs and the same engine. It runs `cli/` if `pnpm build:cli` made
  one: delete that folder before you test a change to the sources.
- Set `CATKIT_START_HIDDEN=1` so the window stays hidden and takes no focus. It still paints
  on the GPU, and browser automation can drive it.
- Ports are not fixed. Read Electron's CDP port from the first line of
  `.catkit-data/DevToolsActivePort`, and the Eve and playground bridge ports from
  `.catkit-data/ports.json`.
- Set `CATKIT_SAVE_DIR=<folder>` to save exports there instead of opening a native dialog,
  which automation can't drive.
- Never point `CATKIT_USER_DATA` at the installed app's data, which holds the person's real
  packs, unless they ask.
- Use a real GPU for the viewport, path tracer, denoising, captures and any timing of them.
  Software renderers such as SwiftShader on Xvfb are far too slow and their numbers mean
  nothing. Xvfb is fine for checks that don't depend on the GPU, such as a dialog's layout.
- Stop only the processes you started, by PID. Don't kill Electron, Eve, Vite or Blender by
  name.

## Blender

- The engine starts its own Blender, without a window, when a job needs it: leave
  `CATKIT_BLENDER_PORT` unset. `node bin/catkit.mjs stop` ends this checkout's engine and its Blender.
- `scripts/blender-bench.ts`, `scripts/stage-render.ts` and `scripts/benchmark.ts` need a standing one:
  run `node bin/catkit.mjs blender serve --port <port>` and set `CATKIT_BLENDER_PORT=<port>`. Port
  9876 may belong to a Blender that other checkouts or apps use.
- Never open a visible Blender window unasked. On Xvfb, set
  `WAYLAND_DISPLAY=no-wayland-headless` (a socket that doesn't exist) rather than unsetting
  it, or Blender falls back to the desktop's `wayland-0`.
- Without a GPU, set `CATKIT_CPU_PREVIEW=fast` before the engine starts.

## Paid and shared services

Concept images (OpenRouter) and Tripo models cost money. Don't generate any unless the task
calls for it; `scripts/fake-providers.cjs` fakes both
([how](docs/providers.md#generating-by-hand)). A chat turn uses the person's plan or key: to try one
without, run a server from `tests/fake-endpoint.ts` and add it as
[a model server](docs/providers.md#your-own-model-server).

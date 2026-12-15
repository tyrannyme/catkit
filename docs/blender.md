# How CatKit drives Blender

Every model job, render and check runs in a Blender process that CatKit's
[engine](cli.md#the-engine) starts and talks to over a local socket. This page is for people
changing that path: `src/engine/blender-pool.ts`, `agent/lib/blender.ts`,
`agent/lib/blender-job.ts` and the `scripts/blender_*.py` helpers.

## The server

- The first job starts `scripts/blender_headless_server.py` inside
  `blender --background --factory-startup`: no window, no add-on, on a free port and with a
  token that every command must carry. It stops after 10 idle minutes, with the engine, or when the
  engine dies. `CATKIT_BLENDER` picks the executable.
- When more than one job waits, a second Blender starts on a computer with room for it: 8 threads,
  16 GB of memory (24 on a Mac) and, on an NVIDIA card, 8 GB (`src/engine/blender-room.ts`). Two
  finish a batch in about two thirds of the time, and an agent waiting behind that batch waits half
  as long. Each takes about 1 GB of memory and 2 GB of the card's. `blender.workers` in the
  [settings](cli.md#settings-reviews-and-money) sets the number instead.
- `CATKIT_BLENDER_PORT` gives the engine a Blender that already runs instead: one started with
  `catkit blender serve`, or one with the MCP for Blender add-on. The standalone
  `serve` command accepts local jobs without a token. Use it only on a trusted computer.
- **Open Blender** (Settings → Connections) opens a separate, normal Blender window to look at or
  edit models. It serves no port: CatKit stops the add-on's server in it.
- The protocol is the add-on's: one JSON command in, one JSON reply out. `callBlender` reads a
  reply once it ends in a brace and parses, and caps it at 4 MB. A job sends back only the last
  4,000 characters its script printed, saying how much was dropped.
- The server reads each connection on its own thread and drops one at once when it doesn't
  start with a JSON object. Some developer tools probe every new localhost port with HTTP and
  TLS and hold the connection open; a server that reads one connection at a time makes a job
  wait behind such a probe for up to 11 seconds. Commands still run in arrival order on
  Blender's main thread, with no read timeout, since a client waits silently while its job
  runs.
- On Linux and macOS **Open Blender** goes through `python3`, which closes every descriptor
  Blender would inherit from Electron (its DevTools socket, shared memory, the GPU) before exec.
- Headless launches set `WAYLAND_DISPLAY` to a socket that doesn't exist. Unset, Blender falls
  back to the desktop's `wayland-0` and opens a window there even under Xvfb.

## Jobs

- A Blender runs one job at a time. Its 3-minute timeout starts when it reaches Blender, and a job
  cancelled while it waits never runs. [Parallel conversations](parallel-conversations.md)
  describes the queue.
- A job past its limit fails with `BlenderTimeoutError`, which the tools pass on unwrapped: it
  tells the agent to make the script cheaper or split it into stages, rather than to correct it.
- Code that calls `sys.exit()` or raises `KeyboardInterrupt` fails its job instead of stopping
  the server. Errors carry their type, the script lines that raised them and the last 2,000
  characters the script printed.
- Each helper file is compiled under its own path with its text in `linecache`, so
  `inspect.getsource(catkit_paint_surface)`, `help()` and tracebacks read the helpers.
- [guide/helpers.md](../guide/helpers.md) lists every helper for agents. `pnpm guide:helpers` writes
  it from the helpers' signatures and docstrings; run it after changing one.
- The job code is trusted local code, not sandboxed. It must keep its edits to its temporary
  scene.

## Speed

Blender is about 5% of a run; the models take the rest. Medians from `scripts/blender-bench.ts`
on `fixtures/cart.glb` (a fast desktop GPU, Blender 4.5.13):

| Call                                  |  Median |
| ------------------------------------- | ------: |
| No-op job                             | <0.01 s |
| Create or refine script (with export) |  0.05 s |
| Create/refine render (preview+checks) |  0.42 s |
| Inspect render (one view)             |  0.33 s |
| Review sheet (five views)             |  0.52 s |
| Review close-ups (contacts)           |  0.67 s |
| Automatic checks (no render)          |  0.14 s |

Repeat it with a Blender of your own: run `node bin/catkit.mjs blender serve --port 9877`, then
`CATKIT_BLENDER_PORT=9877 node scripts/blender-bench.ts 12`.

- `blender_inspect.py` keeps Cycles' session between one job's views
  (`use_persistent_data`) and turns it off at the end. Without it each of a review sheet's five
  views rebuilds Cycles' scene, BVH and kernels, which takes about 85% of the job.
- What is left: Cycles path tracing at about 0.06 s per 512 px view; the construction check's
  overlap search (`_overlaps` and `_face_samples` in `blender_construction.py`), which grows
  with the number of parts and can be half of a preview job; and compiling the helpers, about
  0.04 s a job.
- Starting a trimmed Blender takes 0.21 s once per session and nothing in the profile points
  at Blender's own C code beyond Cycles, so a fork, a custom build or the `bpy` module would
  buy nothing.

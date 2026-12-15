# The headless renderer

The `catkit` command and MCP clients arrange, light and capture scenes, play clips and build
releases with the studio closed. The engine starts a Chromium-based browser the machine
already has, with no window, on a small page that holds the studio's own offscreen viewport,
turnarounds and showcase scene. The same code draws in both places, so the results match.

```
operation → Renderer (src/engine/renderer.ts)
              ├─ playground work, studio open on this library: its window, over HTTP
              └─ everything else: the page (src/renderer/headless.tsx), over DevTools
```

| File                                | What it does                                                                                       |
| ----------------------------------- | -------------------------------------------------------------------------------------------------- |
| `src/engine/renderer.ts`            | Picks the studio or the browser; starts, replaces and stops the browser.                           |
| `src/headless/find-browser.ts`      | Finds the browsers. It never downloads one.                                                        |
| `src/headless/browser.ts`           | Launch flags for each platform, the sandbox, a temporary profile, start and stop.                  |
| `src/headless/cdp.ts`               | The DevTools protocol over a pipe, so no debugging port is open.                                   |
| `src/headless/renderer.ts`          | Serves the page and the packs on a secret loopback address, proves what draws and runs commands.   |
| `src/shared/headless-page.ts`       | The commands the page takes: `playground`, `turnaround`, `showcase`, `film` and `effects`.         |
| `src/renderer/viewport-film.ts`     | A shot's film: where everything is at a time, the seam of its loop, and its frames.                |
| `src/renderer/headless.tsx`         | The page.                                                                                          |
| `src/renderer/viewport-host.ts`     | How a viewport reads packs: the preload bridge in the studio, HTTP on this page.                   |
| `src/renderer/playground-runner.ts` | Runs one playground request in a viewport, for both.                                               |
| `vite.headless.config.mts`          | Builds the page, without the viewport's controls and other parts that only a person uses.          |

`pnpm build:cli` builds the page into `cli/page/`, which ships with the command. A checkout that
runs its sources needs `pnpm build:page` first, and again after a change to the viewport.

A film is always drawn here, since it would hold an open studio's window for its whole length. The page reports each frame, and a command is given up after two minutes without an answer
or a new frame.

## The browser's life

It starts with the first call that draws, in about a second, and ends after 5 minutes without
one or with the engine. The engine gives it one job at a time. When it crashes under a job, a new
one starts and does that job over, once. Cancelling a job stops the wait at once, and the page
drops the work. The browser holds on to the engine by a pipe, so it can't outlive an engine that
was killed; the next start clears the profile such a browser leaves.

Chromium's sandbox stays on. It goes only where it can't work, as root or in a container
without user namespaces; the page is the only thing this browser ever opens, and it reaches no
other address.

## Which browser

`CATKIT_BROWSER`, a path, if it is set, and no other. Else an installed Chrome, Chromium, Edge or
Brave, then a headless shell that Playwright or Puppeteer already downloaded: the first that
can draw. With none of them, calls that draw fail with `renderer_unavailable`, and the error says
what to install. On Debian that is
`apt install chromium-headless-shell`; Ubuntu's `chromium-browser` package only points to a
snap, which containers can't run.

## With and without a GPU

The browser starts on the GPU first. The page draws a known colour and reads it back, so a
browser that only claims WebGPU doesn't count. When that gives nothing, or a software
renderer, the browser starts once more with SwiftShader, which draws on the processor.
`CATKIT_GRAPHICS=software` goes there at once, and `gpu` never does.

A viewport that draws in software (`drawsInSoftware`) leaves out path tracing and averages 4
frames instead of 16. Its pictures are the plain raster ones: the right objects, colours and
shadows, without bounced light. On four processor cores a capture of 400 objects takes about
9 seconds.

## Reading the canvas

Copy a WebGPU canvas with `toDataURL` or `toBlob` (`canvasSnapshot` and `canvasFrame`). Full
Chrome without a window composites in software, and there `drawImage` and
`createImageBitmap` see the canvas as empty, without an error.

A film reads each frame back from the GPU instead (`frameReader`), since a PNG of every frame would
take a second each.

Three refreshes ambient occlusion, shadows and bloom once per display frame. Anything that
draws several frames between two of those calls `beginFrame` before each.

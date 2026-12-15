# Rendering, large packs and lighting

## Rendering

The viewport, captures, thumbnails and turnaround sheets render with three.js's
`WebGPURenderer` and TSL node materials. Where the GPU has no WebGPU, the same
materials run on its WebGL 2 backend; only path tracing needs WebGPU. Setting
`localStorage["catkit:renderer"] = "webgl2"` in the developer tools forces the
fallback for testing.

- **One frame path.** The scene draws once into an HDR target. Its depth feeds
  contact shadows (GTAO), depth of field and the traced image's fog, so no effect
  draws the scene again. Then bloom, tone mapping and grading.
- **Tone mapping** is Khronos PBR Neutral. Palette colours keep their hue and
  saturation up to the highlights, where ACES turns a cyan accent pastel.
- **Anti-aliasing.** SMAA while anything moves. Once the view holds still, 16
  jittered frames average into a supersampled image; captures always use all 16.
- **Shadows** are 16-tap soft PCF, spread by **Shadow softness**. Shadow maps
  redraw only when something other than the camera changes, so orbiting costs one
  scene pass.
- **Assets.** meshoptimizer (wasm) reorders every static mesh for the vertex cache
  and fetch order. Meshes over 4,000 triangles get two simplified levels, drawn
  when their error covers less than a pixel; captures always draw full detail.
  Textures are filtered along the slant (anisotropy 8), so lettering on a long, narrow
  texture stays sharp.
  Identical texture images in different GLBs, such as a pack's shared palette
  atlas, load once. GLBs with `EXT_meshopt_compression` load too.

- **Idle.** The viewport draws only while something changes. The tracer stops at
  its samples or time limit and the still view at its last anti-aliasing sample;
  after that a scene that sits still draws no frames at all.

On a workshop scene of 166 objects and 89 models at 1920×1080 on a fast desktop
GPU, an orbiting frame takes about 150 draw calls and 2.2 ms of CPU time.

## Large packs

A pack's cost should follow what changed, not how big it is. `pnpm ui-bench` measures
it against a running CatKit.

- **Reads.** The window reads a pack as JSON text (`getPackText`, `readPack` in
  `src/renderer/pack-read.ts`) rather than as an object rebuilt on both sides of IPC
  and the context bridge. The main process keeps the text until the manifest's inode,
  time or size changes, whoever wrote it, so a read that finds nothing new costs a
  `stat`.
- **Identity.** `shareUnchanged` gives each read the objects of the last one wherever
  they are equal. An unchanged read renders nothing, and a read that only changed a
  conversation's usage leaves the models, the scenes and the transcript alone. Anything
  memoised on `pack.models` or a scene stays valid. Treat packs in the renderer as
  read-only.
- **Images.** Pack images load from `catkit-asset://<pack>/<path>`
  (`src/main/asset-protocol.ts`), so the browser reads and decodes them away from both
  main threads. `readAsset` remains for the agent and the clipboard, which need the bytes.
- **Tray and outline.** The grid and the Objects list are memoised, and each card and
  row renders only when its own model or selection changes. Filters apply at low
  priority, so typing in the search is never held up by the grid. Cards off screen use
  `content-visibility` and cost no layout or paint. A thumbnail already loaded this
  session has its image in its first render, and new ones encode in a worker.
- **Scene and Model views.** Leaving a scene keeps its objects, materials and instancing
  batches, so coming back from the Model view doesn't load the scene again or build its
  shaders from nothing. The objects meet any change made meanwhile, as placed objects
  always do. The panels paint before the first draw after a switch.
- **Repeated objects.** Copies of a model's static meshes draw as one instanced batch
  (`viewport-asset-instancing.ts`). A copy leaves its batch the frame its material
  differs from the model's in any field that changes a draw, such as an instance
  colour. That check runs on every scene change, so it reads a fixed list of fields by
  name: about 4 ms for 1,400 objects of 324 models, where a loop over each
  material's keys took 16 ms or more.
- **Loaded models.** The viewport keeps a model file loaded while something shows it
  or a model selects that version, plus the 16 most recently shown others, so flicking
  between versions stays quick and the agent's earlier versions don't stay in memory
  until the pack is closed.
- **The agent's wait.** While the agent waits for the playground to settle, it checks
  the scene by identity and compares contents only when a new scene object arrives.

## Realistic lighting

The Model view, the playground and their captures are path traced with
[three-gpu-pathtracer](https://github.com/gkjohnson/three-gpu-pathtracer)'s
WebGPU compute tracer, on the same GPU device as the viewport. The WebGL 2
fallback stays raster. While
anything moves, the viewport shows the usual raster render. Once the camera and
scene have held still for a moment, the traced image fades in over it. It keeps
gathering samples until every pixel has 256, or for at most 12 seconds; then
[Open Image Denoise](https://www.openimagedenoise.org) removes the remaining grain
(see below), the still view finishes its anti-aliasing and the viewport goes idle. Light bounces between
surfaces, so colour bleeds onto nearby surfaces, corners and contact points
darken, and emissive materials light what is around them.

The tracer sees the scene's own lights. The sun and ambient fill become one sky:
the fill's gradient at the brightness the raster fill gives matte surfaces, plus
a sun disc carrying the sun's strength. The disc's size follows **Shadow
softness**, so shadows get real penumbras. Point and spot lights are traced as
they are. Light gathered after the first bounce is clamped, as Cycles' Clamp
Indirect does. Without the clamp, a light placed a few centimetres from a lantern
leaves speckles that take thousands of samples to settle.

The tracer reads every UV set, repeated assets as instanced batches, and
skinned and morphing meshes in their current pose. It gets a scene of its own
with only the traced meshes, the local lights and the sky.

Transmissive glass casts no shadow in the tracer, so sunlight reaches a room
through its windows. The panes still tint and reflect what is seen through them,
and a textured pane still dims the bounce light that passes it, so clear glass
should be untextured.

The tracer leaves out water, particles, the grid, wireframes, rig bones, gizmos
and placement previews. Raster draws them over the traced image, depth tested
against the scene (rig bones draw in front of it), and water still reflects the whole scene. Fog is applied to
the traced image from the scene's depth, the way three applies it to raster
materials. Bloom, colour grading and depth of field run on the traced image.
Contact shadows fade out under it, since the traced image already has real
occlusion.

Captures, including the agent's, gather 256 samples, or as many as they can in
4 seconds, denoise them and show the result in full rather than faded. The 4 seconds
start once the tracer has compiled and built its scene, which a capture does on the
spot if needed; denoising comes after them (a fraction of a second, given up after 4). Agent captures
also wait for the tracer to rebuild after a scene change while the window is visible.
If the tracer fails on a scene, the viewport logs it and stays raster.

**Denoising.** The traced image is run through Open Image Denoise
([oidn-web](https://github.com/pissang/oidn-web), on the viewport's own WebGPU
device) with the guided model: it also gets the albedo and normals of the traced
scene, rasterized at the same size, so edges and textures stay sharp. It runs once
the tracer stops, at 256 samples or at the 12 second limit, which is the case
three-gpu-pathtracer's own denoise hook misses, and again for every capture. Any
change to the scene or the view discards the result: the raw traced image shows
again while it gathers samples. The weights are `rt_hdr_alb_nrm.tza` (1.8 MB;
Apache-2.0, from [RenderKit/oidn-weights](https://github.com/RenderKit/oidn-weights),
licence beside it in `src/renderer/assets/oidn/`). They ship inside the app and
load locally, and so does oidn-web, the first time a trace finishes. On a fast
desktop GPU a pass over a 1600×1200 capture takes about 170 ms and over the 828×559
viewport about 200 ms, weights loading and compiling included. At 128 samples, against a
2048 sample render, the base `rt_hdr_alb_nrm` is the closest of the guided weights (43.9 dB,
against 43.6 for `calb_cnrm_large`, which is 4× the size and 1.5× the time, and 43.5 for
the small one); all of them gain 3 to 7 dB over the raw image. If OIDN can't start (no WebGPU, weights missing, a device error) or a pass
overruns, the raw traced image stays and the log says why.
`localStorage["catkit:denoise"] = "off"` turns denoising off, to compare.

## HDRI lighting

A scene can be lit by an HDR environment map (`.hdr` or `.exr`) instead of the
generated sky and fill. **Lighting ▸ HDRI** imports one into the pack's
`environments/` folder (up to 64 MB; a note says how much releases and backups grow
above 24 MB) and lists the pack's HDRIs as previews. Its settings live in the scene's
`environment.hdri`: the file, **rotation** around Y, **strength**, whether it is
the **backdrop** (otherwise the generated sky stays and the HDRI only lights and
reflects), a backdrop **blur**, and whether it also lights the **Model view**. That is
off by default, so models are still judged under the neutral stage; it never shows
there as a backdrop. Thumbnails and Blender reviews are unaffected.

The sun stays a directional light, since only it casts raster shadows. On import
CatKit finds the map's sun (the region 24 times brighter than the median sky,
within 12° of the brightest pixel), clips it out of the map and measures its
direction, colour and strength. The map and its sun are then scaled together to light
an upward-facing surface as the default sun and fill do, so any HDRI starts at the
default exposure and keeps its own sun-to-sky contrast. Choosing an HDRI moves
the scene's sun onto the map's own. Turning the HDRI turns the sun with it, and its
**strength** scales the sun with the sky, since the two were calibrated together; the
sun's own sliders fine-tune it after that. **Match sun to HDRI** puts it back.
Overcast maps have no sun and leave it where it is.

Each tile in the HDRI list has a remove button (shown on hover or focus) that opens a
confirm alert: the title asks the question, focus starts on Cancel and the red button
says **Remove HDRI**. It deletes the file and its preview from the pack. An HDRI a scene
is lit by is not removed: the alert names those scenes and only offers Close, so you
pick another HDRI there first.

The viewport decodes the file, prepares it (sun, scale) and converts it to half float
in a Web Worker, and gets the pixels back by transfer, so a 4K map doesn't hold the
window for a second; without workers (tests) it runs inline with the same result. It
loads the map in half float, PMREM-filters it for reflections and keeps
only the current one on the GPU. The path tracer gets the same map, turned and
scaled as raster shows it, plus the usual sun disc, so traced captures match. Agent
captures wait for the map to load. The agent sets the HDRI through
`arrange_playground` (`environment.hdri`, null removes it) or lights a scene with a
`polyhaven_download` file through `hdriFile`, which copies it into the pack and keeps
its Poly Haven record and CC0 provenance. Backups carry the pack's HDRIs. A release
ships the showcase scene's map as `Scenes/<scene>.hdr` (or `.exr`), with its rotation,
`energy` (CatKit's scale times strength), backdrop and blur in the scene's JSON and
its provenance in the manifest and README. The store images' cover and turn show it.

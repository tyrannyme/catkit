# Eve patch

`eve@1.0.0-rc.10.patch` is pinned through `pnpm-workspace.yaml` and the lockfile. It
makes these changes:

- **Windows file locks** (`shared/rename-with-retry.js`,
  `execution/sandbox/bindings/just-bash.js` and `local-provider-utils.js`, and the
  compiled `@workflow/world-local` retry loop). Renames retry longer on transient
  `EBUSY`/`EPERM`.
- **Dev server keep-alive** (`internal/nitro/host/dev-host-supervisor.js`).
  `eve dev` workers call the dev server over pooled loopback sockets for
  workflow state and model credentials. Node closes idle sockets after 5 s, so a
  worker busy longer than that, such as building a prompt with many large
  previews, reused a closed socket and the turn failed with "A network request
  failed before completing (fetch failed)". Idle sockets now stay open for 5
  minutes.

Eve 1.0 does what the earlier patch's image artifacts did, so that change is gone.
It hands session history between Workflow steps as immer versions, and Workflow
stores a frozen value it already holds by reference and a changed one as only its
change, so a step no longer writes another copy of every preview PNG. Eve 0.83 had
already replaced the token-estimate change, by estimating image tokens from their
dimensions.

Recheck each change when upgrading Eve: copy unchanged files over, and port the
rest to the new code. Remove a change once Eve does the same. Run
`pnpm test` to verify that large previews reach the
model boundary as images, that a step carries a preview to the next as the same
object, and that text compaction still works.

# three-gpu-pathtracer patch

`three-gpu-pathtracer@0.0.27.patch` fixes three bugs in the WebGPU tracer and changes
how it traces shadow rays:

- **Texture atlas UV channel** (`src/webgpu/AtlasTexture.js`). The atlas copies
  each scene texture into its pages by drawing a quad with the texture as a map,
  and the map kept its own UV channel. The quad only has the first UV set, so a
  texture read through `uv1`, as CatKit's palette atlases are, filled its tile
  with one texel's colour and every palette model traced in a single colour. The
  copy now samples the first UV set; the tracer still reads the texture through
  the mesh's own set.
- **Environment cache** (`src/webgpu/WebGPUPathTracer.js`). `TextureCache` hashed
  a fresh clone of the texture, whose new uuid made every hash differ, so each
  `setScene` converted the whole sky to half floats and rebuilt its sampling
  tables, 25 ms on the main thread for CatKit's 1024×512 sky. It now hashes the
  texture itself and clones it only when it changed.
- **Shadows from materials that cast none**
  (`src/webgpu/nodes/PathtracerBVHComputeData.js`, `intersectRange`). The tracer packs
  each material's `castShadow`, but only its WebGL shaders read it, so CatKit's glass,
  which sets it to false, still cast a full shadow. Shadow rays now pass such
  materials. In a scene of six dice, the glass and resin ones lost their shadows,
  and the 2048-sample reference changed by ΔE76 1.35 there, against 0.24 to 0.45 on
  scenes without glass.
- **Any hit for shadow rays** (same function). A shadow ray only needs to know whether
  anything blocks it, but it ran the closest-hit search, testing every box and
  triangle nearer than the best hit so far. On its first accepted hit it now sets the
  hit distance to 0, which fails every later bounds test, and returns. The result is
  the same; the library's megakernel takes 4 to 19 % less time per sample (more with
  more bounces), its wavefront tracer 0 to 3 %.
- **Megakernel hit records** (`src/webgpu/compute/PathTracerMegaKernel.js`). The BVH
  traversal trusts its caller to hand it a cleared hit record: it skips every box and
  triangle beyond `didHit`'s distance. The megakernel declares its records inside the
  path loop and, on this machine's WebGPU, they kept the previous cast's hit, so a
  bounce ray only found surfaces nearer than the last hit and a shadow ray after an
  occluded one (distance 0, from the change above) found nothing. Bounce rays passed
  through walls: dark in a closed room, open sky outdoors, which lit a lamp-lit
  workshop 22 % too bright and the inside of a hut. Both records are now
  cleared before each cast. The wavefront tracer casts once per thread and was right.

Remove each change once the tracer does the same. Check the first by path tracing
a palette-atlas model in the viewport: it should show its palette, not one flat
colour. Check the second by changing the sky, which should still relight the
traced image, while a profile of an edit to the scene shows no `updateFrom`.
Check the third by tracing a glass pane in sunlight: it should cast no shadow. Check
the fourth with the render bench (`pnpm render-bench`):
references on scenes without glass should stay within their own noise. Check the
fifth with the bench's known-answer scenes (`render-bench --analytic all --modes
wavefront,megakernel`, about a minute): a point light in a closed sphere of albedo ρ
must give exactly 1 + ρ times more light with one bounce than without, in both
backends. Before the fix the megakernel gave 1.19 for ρ = 0.5.

To change the patch, run `pnpm patch three-gpu-pathtracer@0.0.27` (it applies this
patch to the copy it extracts), edit that copy, then `pnpm patch-commit <its folder>`,
which rewrites the patch and its hash in `pnpm-lock.yaml`.

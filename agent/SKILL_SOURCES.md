# Sources behind the skills

What CatKit's skills, memory and Blender helpers were built from. The skills are original
text unless a section says otherwise.

## Conversation memory

[Victor Taelin's UniiChat design](https://gist.github.com/VictorTaelin/91837951a5ce5b38f341ec1ba1df6449)
informs the per-thread memory in `lib/chat-memory*.ts`: flushed append-only logs,
512-byte binary summaries, last-message merge age, persisted 64–128 KB views,
16–32 KB compaction views, four-line Anthropic cache blocks, and zoom/date tools.
Messages and extracted images live under each pack's `chat-memory/<thread>/`, so
project backups retain them.

Each thread starts a fresh Eve session after each settled
turn. Steering and approvals stay in the running session. Eve's native compaction
remains a safeguard inside unusually long tool loops. Summaries run as messages
arrive, with a separate worker lease and short archive-write locks. Model calls
never hold the archive lock, and a new turn does not wait for summaries.
Codex uses Luna, Claude uses Haiku, and OpenCode Go uses the selected builder.
Summary usage is included in the thread's spend. Thoughts are not archived.

The compactor uses a dedicated stable instruction prompt and no tools, rather than
reusing the builder's full tool schema and system prompt. It shares its own cached
prefix across summaries. When summaries lag or fail, recall includes archived originals directly
where they fit, then explicitly marked excerpts and zoomable archive ranges to
stay within its byte budget. These temporary retrieval hints are never persisted
as summaries. Zoom works even before a range has been summarized; a subsequent
event or turn retries unfinished work, including after a worker process crashes.

## Asset skills

The runtime skills are original, focused CatKit instructions. These upstream sources informed the workflow; their scripts,
installation instructions and tool declarations were not copied or installed.

| Source                                                                                                                                        | Useful guidance                                                                                                    | CatKit adaptation                                                                                                                                                                                                                                                                 |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [create-game-assets](https://github.com/gamedev-skills/awesome-gamedev-agent-skills/blob/HEAD/skills/disciplines/create-game-assets/SKILL.md) | Shared art direction, representative assets, family consistency and contextual validation.                         | Use existing pack style/brief records; keep concepts, samples and generated GLBs distinct. Omit raster-specific production steps and unavailable tools.                                                                                                                           |
| [blender-image-to-3d](https://github.com/majidmanzarpour/blender-game-skills/blob/main/skills/blender-image-to-3d/SKILL.md)                   | Proportions before detail, explicit inference, repeatable views and review of exported geometry.                   | Scale review effort to the asset. Do not claim silhouette metrics without measurement or require user approval at every modeling phase. No dependency on its standalone scripts.                                                                                                  |
| [blender-modeling](https://github.com/roble3/cc-blender-skill/blob/HEAD/plugin/skills/blender-modeling/SKILL.md)                              | Structural blockout, named parts and choosing operations by geometry.                                              | Avoid universal subdivision/modifier stacks, fixed-size overlaps and obsolete normal APIs. Scope code to CatKit's temporary work scene.                                                                                                                                           |
| [blender-materials](https://github.com/roble3/cc-blender-skill/blob/HEAD/plugin/skills/blender-materials/SKILL.md)                            | Intentional material roles and portable shader setup.                                                              | Correct the claim that intermediate metallic values are inherently invalid. Prefer Principled emission; do not imply a Cycles effect automatically survives GLB export.                                                                                                           |
| [blender-uv-texturing](https://github.com/roble3/cc-blender-skill/blob/HEAD/plugin/skills/blender-uv-texturing/SKILL.md)                      | Atlas regions, map color spaces and complete surface coverage.                                                     | Separate RGB normal maps from scalar height maps; avoid its Bump-for-both recipe and version-specific alpha API. Require real texture access, UV coverage and exported inspection.                                                                                                |
| [blender-export](https://github.com/roble3/cc-blender-skill/blob/HEAD/plugin/skills/blender-export/SKILL.md)                                  | Deliberate delivery format and validation after export.                                                            | CatKit tools own GLB export. Replace file-existence checks with visual and statistical review; use task-specific budgets instead of arbitrary universal caps.                                                                                                                     |
| [vgpu Blender assets](https://github.com/vercel-labs/vgpu/tree/b102ed88ca1937a02f3a1fd19894958dccca9b00/skills/vgpu/blender) (MIT)            | Detail representation, high-to-low baking, cylinder cap normals, fitted parts, feature scaling and contact repair. | Condensed into `blender-modeling`, `blender-uv-texturing` and `asset-review`, sized to CatKit's three-minute job and tangent-less GLB. The cap-normal fix was checked on an exported Blender 4.5 cylinder. Omitted WebGPU delivery, codecs, bake caches and multi-agent handoffs. |

## Poly Haven

The `polyhaven` skill is original CatKit guidance. It uses
Poly Haven's [public API](https://api.polyhaven.com) under its
[terms](https://github.com/Poly-Haven/Public-API/blob/master/ToS.md) (identifying
User-Agent, say where shown content comes from) and its
[CC0 licence](https://polyhaven.com/license). Terms, endpoints and the cache are in
[docs/polyhaven.md](../docs/polyhaven.md). No Poly Haven code or assets are bundled; they
are downloaded on request.

## Correctness references

- [Blender Principled BSDF](https://docs.blender.org/manual/en/4.0/render/shader_nodes/shader/principled.html)
  describes metallic as a blend and includes emission in the material model.
- [Blender glTF material export](https://docs.blender.org/manual/en/3.3/addons/import_export/scene_gltf2.html)
  documents recognized texture connections, tangent-space normal maps, Non-Color
  data, and metallic/roughness/occlusion channel conventions. Installed Blender
  and renderer capabilities still determine support for optional extensions.
- [Blender 4.1 Python API changes](https://developer.blender.org/docs/release_notes/4.1/python_api/)
  records removal of `Mesh.use_auto_smooth`; it was not first removed in 5.x as
  the upstream modeling skill suggests.

## Deliberate runtime limits

The skills name CatKit tools rather than upstream MCP commands or shell helpers.
Image generation approval remains in `generate_reference_image`. Reference image
inspection does not itself load a texture; create/refine accept `referenceIds`
and expose temporary texture paths through `catkit_references`. GLB creation and
refinement use an isolated scene and retain in-progress status. Visual inspection
is required before a completion claim; unavailable inspection must be disclosed.

## Polished stylized craft

`polished-stylized` is an original CatKit skill for smooth, console-quality
stylized assets. Its helpers live in
`scripts/blender_surfaces.py`; their detail maps are generated from filtered
noise in Blender and contain no third-party texture data.

## Authored stylized low-poly field guide

`stylized-low-poly` is an original CatKit skill grounded in three measured CC0
Kenney assets, not copied modeling prose. The small vendored set lives in
`fixtures/studies`: Fantasy Town Kit 2.0 cart plus its colormap; Furniture Kit 2.1
chair; Nature Kit 2.1 tree_simple. Each original license and a SHA-256 provenance
manifest are included. Headless Blender produces shaded/clay-wire studies; the
sheets include explicit 96px/48px screen-footprint examples. Measurements and
source-render scripts are checked in. `read_asset_study` makes one guide/sheet
callable by the runtime agent; it requires no sandbox or web access. The `barrel`
and `handcart` studies are props made with CatKit, kept as examples of minimal props;
their guides include the authored job code.

The reusable `scripts/blender_palette.py` implementation is original: packed
vertical-gradient atlas, explicit palette UVs and ring-profile geometry. Blender
job tests validate exported image/UV data, source-image persistence, profile
triangle count and face normals. Saved project palette edits never mutate an
existing model revision.

## Tested geometry generators

`blender-generators` documents CatKit's small adapter over the official
[Extra Mesh Objects](https://extensions.blender.org/add-ons/extra-mesh-objects/)
0.4.1 geometry modules. Setup downloads a pinned, hash-verified GPL-3-or-later
archive into CatKit's data directory and retains its license; upstream source is
not copied into this repository. The adapter uses geometry functions without
registering interactive operators. It fixes measured dimensional/topology issues
and checks scene isolation and real GLB exports.

## Voxel art

For `voxel-art` and `scripts/blender_voxels.py`.

- The [MagicaVoxel file format](https://github.com/ephtracy/voxel-model/blob/master/MagicaVoxel-file-format-vox.txt)
  and its [scene extension](https://github.com/ephtracy/voxel-model/blob/master/MagicaVoxel-file-format-vox-extension.txt)
  define the chunks the reader and writer use. Where the spec and real files
  differ, jpaver's [`ogt_vox.h`](https://github.com/jpaver/opengametools/blob/master/src/ogt_vox.h)
  decided: version 200 files, rotation rows applied as columns, and the RGBA
  chunk's off-by-one colour index.
- Mikola Lysenko's [meshing article](https://0fps.net/2012/06/30/meshing-in-a-minecraft-game/)
  compares culled and greedy meshing. Greedy quads leave T-junctions that break
  CatKit's part and floating checks, so the mesher culls hidden faces and merges
  same-colour faces with a limited dissolve instead, which keeps the mesh closed.
- Commercial voxel packs (Max Parata, Vedia Games, Mini Mike's Metro Minis) ship
  `.vox` sources beside OBJ/FBX/GLB, with one shared palette texture; CatKit
  releases do the same.

## PS1 style

For `ps1-style` and `scripts/blender_psx.py`.

- PS1 hardware facts come from [psx-spx](https://psx-spx.consoledev.net/graphicsprocessingunitgpu/):
  256×256 texture pages, 4-bit and 8-bit palettes, colour 0 as transparency,
  no perspective correction or Z-buffer, Gouraud modulation and 4×4 dithering.
  Typical budgets come from the [Polycount retro 3D art FAQ](https://polycount.com/discussion/226167/)
  and Andy Gavin's [Making Crash Bandicoot](https://all-things-andy-gavin.com/2011/02/04/making-crash-bandicoot-part-3/).
- Today's scene: [Haunted PS1](https://hauntedps1.itch.io/demo-disc-flipside-frights),
  Puppet Combo, Crow Country (SFB Games), Fear the Spotlight, Heartworm's
  [one painted atlas](https://survivalhorrors.com/exclusive-heartworms-michael-jentsch-on-making-ps1-style-horror),
  and itch.io PSX packs with 64–256 pixel textures. David Colson's
  [PS1-style renderer](https://www.david-colson.com/2021/11/30/ps1-style-renderer.html)
  notes that artists painted lighting into textures.
- Affine warping, vertex jitter, fog and dithering of the frame are engine
  shader effects (for example MenacingMecha's Godot PSX demo), so the skill keeps
  them out of the asset and puts painted detail, palettes, cutouts and baked
  vertex light in it.

## Facial expressions

For `facial-expressions`. The expression names follow the
presets of [VRM 1.0](https://github.com/vrm-c/vrm-specification), so a game can drive any
character the same way. The advice against bending paint, and the technique of painted
patches that lift through the skin, come from CatKit's own renders of a painted head.

## Character animation

For `character-animation`, `imported-rig-animation` and
`platformer-moveset`. The text is original; the sources set its numbers.

- **Principles.** Frank Thomas and Ollie Johnston, _The Illusion of Life_ (1981), as
  summarised in [Twelve basic principles of animation](https://en.wikipedia.org/wiki/Twelve_basic_principles_of_animation),
  gave the twelve principles, which the skill turns into angles, frames and offsets.
- **Body mechanics.** Richard Williams, _The Animator's Survival Kit_ (2001): the
  frames-per-step table (4 a very fast run to 24 a slow step, at 24 fps), Milt
  Kahl's twelve-frame natural walk, the widest arm swing at the down position, runs
  with both feet off the ground and successive breaking of joints. The
  [Monmouth walk-cycle notes](https://animation.monmouth.edu/instruct/?p=351)
  follow its contact, down, passing and up construction.
- **Game animation.** Jonathan Cooper, _Game Anim: Video Game Animation Explained_,
  and Cooper's [notes on anticipation](https://www.gameanim.com/?p=115): short
  anticipation for the player, long for enemies, and feel over looks. Steve Swink,
  _Game Feel_ (2009), on Super Mario 64's direct control. Kyle Pittman's GDC 2016
  talk [Building a Better Jump](https://gdcvault.com/play/1023148/Math-for-Game-Programmers-Building)
  for jumps shaped by height and time rather than raw gravity. MoCap Online's
  [platformer guide](https://mocaponline.com/blogs/mocap-news/platformer-animation-guide)
  (a vendor blog, unsourced) agrees on 0–4 frame jump anticipation, physics that
  fires before the clip, and stride that matches speed.
- **Super Mario 64.** Timings come from the [n64decomp/sm64](https://github.com/n64decomp/sm64)
  decompilation: `src/game/mario_actions_*.c`, `mario.c` and `mario_step.c` for
  actions, chain windows, landing cancels, jump speeds and gravity, and the
  `assets/anims/` headers for each animation's frame count. Airtimes are derived
  from its gravity and jump speeds.
- **glTF and engines.** The [glTF 2.0 specification](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html)
  (interpolation modes, slerp, four joints per set, no loop flag); Blender 4.5's
  [glTF manual](https://docs.blender.org/manual/en/4.5/addons/import_export/scene_gltf2.html)
  and [export operator](https://docs.blender.org/api/4.5/bpy.ops.export_scene.html)
  (actions mode, sampling every frame, reset pose bones); three.js's
  [GLTFLoader](https://github.com/mrdoob/three.js/blob/dev/examples/jsm/loaders/GLTFLoader.js)
  (cubic splines, sanitized node names); Godot's
  [import naming](https://docs.godotengine.org/en/stable/tutorials/assets_pipeline/importing_3d_scenes/node_type_customization.html)
  (clips named with `loop` or `cycle` loop). Candy-wrapper twist under linear blend
  skinning follows Autodesk's [smooth skinning notes](https://help.autodesk.com/cloudhelp/ENU/MayaCRE-CharacterAnimation/files/GUID-630C335C-B63E-4F2E-A4A4-AEA1DD00B0D6.htm).

Measured in a headless Blender 4.5, and why the helpers do what they do:

- The helper, probe, run and pose check work on rigs with Mixamo's 65 bone names, with or
  without the `mixamorig` prefix, in centimetres under a 0.01 scale, with odd bone rolls, and
  on three.js's Mixamo examples Michelle (splayed legs, a mirrored leg axis) and Xbot (every
  bone at world axes).
- `catkit_add_clip` can't key an imported armature's bones. Keyed on the skinned mesh instead,
  it would build a second rig whose motion does nothing, so it refuses.
- Sparse keys ease to a stop at a loop's seam: a fin passing through rest mid-swing slows to
  2.96° a frame there against 7.41 a frame later. With cyclic curves it keeps 9.91 against
  9.35.
- Importing a 30 fps clip into a 24 fps scene cuts a walk short (a 3.2 cm gap) or, exported
  by track, pads it a frame. Importing at the clip's own rate returns every clip with its
  original length, key count and seam.
- Cyclic curves repeat over their own keys, so a part keyed over only part of a looping clip
  would repeat: a 1 s idle's fin flick at 0–0.3 s plays 3.4 times and pops 50° at the seam.
  Each part's curves therefore span the clip, holding its first and last poses.
- Measuring a skinned mesh per vertex through its joints reads straight from the binary into
  running bounds: 33 ms for 300,000 vertices, against 404 ms through per-vertex objects.

## Standard humanoid skeleton

For `humanoid-characters`. The bone names and hierarchy were
checked against three primary sources, which agree on them:

- Godot 4.7.2's `SkeletonProfileHumanoid`, read from the engine itself
  (`get_bone_name`, `get_bone_parent`, `get_reference_pose` for every bone): Root, Hips,
  Spine, Chest, UpperChest, Neck, Head, Left/Right Shoulder, UpperArm, LowerArm, Hand,
  UpperLeg, LowerLeg, Foot, Toes, plus eyes, jaw and fingers. Root is its `root_bone`
  and Hips its `scale_base_bone`.
- VRM 1.0's [humanoid](https://github.com/vrm-c/vrm-specification/blob/master/specification/VRMC_vrm-1.0/humanoid.md)
  (the same names in camelCase; Chest, UpperChest, Neck, Shoulder and Toes optional,
  a missing bone's children hanging from the nearest one present) and its
  [T-pose](https://github.com/vrm-c/vrm-specification/blob/master/specification/VRMC_vrm-1.0/tpose.md)
  (facing +Z, arms along X parallel to the ground, legs and feet straight, toes forward).
- Unity's [`HumanBodyBones`](https://docs.unity.com/en-us/engine/current/script-reference/unityengine/humanbodybones)
  (the same names, Chest and UpperChest optional; its thumb bones differ, which CatKit
  leaves out with the other fingers).

CatKit leaves out the optional UpperChest, eyes, jaw and fingers, keeps Godot's Root for
root motion, and fixes each bone's rest rotation so clips pass between characters as
they are.

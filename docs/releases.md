# Releases, backups and the pack check

## Releases

A release is the ZIP uploaded to a store page, such as `WillowMarket_v1.1.zip`.
**Leave out** removes a model’s files and all its copies from the showcase GLB.
Visible copies still appear in the picture. Hide them to leave them out of the picture too.
Folders set paths in the ZIP without moving revision files.

```text
GLB/       each piece's selected version, with its textures and collision inside
FBX/       converted from the GLB by headless Blender and cached beside it,
           one take per animation clip
Blend/     the Blender scene for each version that has one
VOX/       voxel pieces' MagicaVoxel source, for editing in MagicaVoxel
Previews/  each version's turnaround sheet
Textures/  every distinct base colour texture in the GLBs: the palette atlases
           (left out when the pieces use flat material colours)
Scenes/    the showcase scene as one GLB, a picture of it, and its camera, saved shots and lighting as JSON
effects/   particle tables, one Godot script and a scene for each effect, when present
LICENSE.txt, README.txt, manifest.json
```

**Releases** in the app bar opens on **New release**, which checks the pack as it
opens and again after every change:

- **Version** suggests the one after the last release (1.0, then 1.1) and names the
  file. Versions are dotted numbers. Building a version again replaces its History
  entry.
- **Pieces** shows each deliverable with its version, marked **New** or **Updated**
  against the last release. A piece that isn't Ready or has no GLB
  blocks the build; **Mark ready**, **Open** and **Leave out** (make it scene
  support) sit beside it. Pack-rule results are warnings on the piece and don't block;
  a warning shared by several pieces, such as the same file-name rule, shows once with
  those pieces as thumbnails. Pieces with problems come first; the ones that pass every
  check fold into a collapsed "N pieces pass" row that opens on click, so a big pack
  doesn't mount hundreds of thumbnails when the dialog opens.
- **License** is what LICENSE.txt holds, saved with the pack. For CC0-1.0, CC-BY-4.0 and
  CC-BY-SA-4.0 (or a plain spelling of them, such as "CC0" or "cc by 4.0"), the file names the
  pack and holds the official text in full (`src/main/license-texts.ts`). Any other text is
  written as it is, with a warning when it is only a name, such as "MIT". **Start from your
  profile** fills in the default license from **Settings → Profile**.
- **README notes** is your own text at the top of README.txt, saved with the pack.
- **Showcase scene** picks the scene, saved with the pack; until one is picked it is
  the first. The GLB holds visible deliverables, terrain and water. Scene support
  models stay in the picture only. README.txt and manifest.json list those omissions.
  The GLB leaves out lights, cameras and editing helpers. Its JSON records the saved
  camera and the resolved sun, sky,
  ambient light, fog, floor (`hidden` when the scene has none) and exposure, in the GLB's Y-up metres. The picture beside it is
  1920 × 1080, drawn from the scene's saved camera. The store images' cover and turn show
  the same scene.
- **Godot check** shows whether the latest pack check failed any piece or predates a
  piece's version. It doesn't block the build; **Check again** opens the check.

**Build** stays disabled with the number of problems beside it until nothing blocks.
It renders missing turnarounds, assembles the showcase scene, makes the FBX
copies it needs, then asks where to save. A missing showcase HDRI stops the build before
CatKit writes the ZIP. FBX copies are Y-up, −Z forward, metre scale, with their textures inside; this
was verified by Blender and Assimp round trips, not in Unity or Unreal themselves.
Each conversion opens its FBX again and compares it with the GLB: triangles, size, node
names, clips, each material's textures and where they sit on it. A difference fails it, and
what FBX can't hold is listed as `leftOut`. An FBX doesn't say which UV map a texture uses and
programs take the first, so the conversion puts the one the textures use there, tiling included.

A version imported from a GLB can ship as soon as it meets the same review and pack
requirements as any other version. The ZIP includes its GLB, FBX and preview. If the
version has no Blender source, its manifest entry says `"hasBlend": false` and README.txt
marks the piece “no Blend file”. A Blend file from an older version stays out of the ZIP.

Leave **Include FBX** checked for both GLB and FBX. Clear it to skip FBX conversion
and omit the folder, even if the copies already exist. The choice stays with the pack.
From the command line use `catkit pack edit PACK --no-release-fbx`, or call
`update_pack` with `releaseFbx: false`. For one ZIP, `catkit pack release PACK --no-fbx`
or `build_release` with `fbx: false` overrides the pack. Use `--fbx` or `fbx: true`
to include copies again for one build. Without FBX, the manifest says `"hasFbx": false`
and README.txt lists only the formats included.

An FBX copy is made once for each version. Beside it, `….checked.json` has the hashes of the GLB, of
the converter's scripts and of the copy, and Blender's version. While all four are the same, a
release uses the copy again. Otherwise it converts the model anew, and so it does with a copy that
has no such file. The GLBs, with their collision, are made anew for every ZIP, which takes
milliseconds each. If CatKit cannot verify the Blender version, it tries to convert again.

Use `catkit pack release PACK --rebuild` or `build_release` with `rebuild: true` to
make fresh previews and any requested FBX copies for the selected versions. This also works for
drafts. Use `--overwrite` separately to replace an existing ZIP.

In the GLBs, the texture coordinates a material uses come first: `TEXCOORD_0`, then `TEXCOORD_1` when
it uses two, so engines that read only the first set find the palette. Blender writes the sets in the
order of the mesh's UV maps, where an empty one can come before the palette's, so
`src/main/glb-texture-sets.ts` puts the used ones first after the export, drops an empty map that no
texture reads, and keeps one the model's maker put there behind them. A release does the same for
versions saved without it, and leaves the versions themselves as they are.

`catkit pack release`, or `build_release` for an MCP client, builds the same ZIP with no
window open: a [headless browser](headless-renderer.md) draws the turnarounds and
assembles the scene with the studio's code. `catkit pack check` lists what blocks it, and
says what the ZIP will hold: the license, the showcase scene, and what each model collides as.

Each GLB from `catkit model export` matches the one in the release, including collision.
Its `releaseBytes` is the file size before ZIP compression. If fitting fails, the file
still exports without the added collider and `releaseError` explains why.

Primitives of a mesh with matching attributes share vertices. A different normal, colour,
UV, skin weight or morph target keeps a vertex separate. The GLB uses the smallest index
type for each primitive and shares duplicate data. Clips keep the tracks that return a
part to rest if any clip moves it. Other rest tracks can go unless they set the clip's
length. CatKit leaves the original layout in place for sparse accessors and extensions
that may refer to the original buffers, such as compressed meshes.

While it runs, other agents go on working. The command draws previews while Blender
converts the models. Up to four FBX copies share one Blender start, each in an empty scene.
Other jobs get turns between groups and between pictures. The release holds
no lock on the pack. It ships the versions selected once the showcase scene was drawn,
whatever is saved after that. Its progress counts the ZIP's files, those that are ready and those
still to make, and its result says how many FBX copies were `made` and `reused`.
`timingsMs` measures the showcase, FBX copies, previews and packing, including time
waiting for a turn. FBX and preview times overlap.

A newer job waits for the renderer. It cannot cancel a preview. A busy studio window
can time out while waiting to draw the showcase. The headless browser stops if a
drawing command does not answer within about two minutes. The release error names
the picture and reports the renderer's reason. Stopping a chat turn can send
`cancel_job`, just like `catkit job cancel`. Stopping the engine interrupts the job.

**Export as WIP**, beside Build, builds despite the problems with single pieces, for
sharing work in progress. The ZIP is named `…_v1.1-wip.zip`, and its README.txt,
opening with "WORK IN PROGRESS", lists the problems it was built despite;
`manifest.json` has `"wip": true`, the same list as `problems` and `1.1-wip` as the
release. Pieces that aren't Ready are included as they are. Pieces that can't be built (no GLB, an unusable
folder, a path another piece already takes) are left out. The license and showcase
scene still have to be fine, and at least one piece needs a GLB. A WIP build is not a
release: it isn't recorded in History, so the version isn't used up and the next
suggestion is unchanged. Show in folder finds it until CatKit quits.

From a terminal or an MCP client, a draft can be of some models only:
`catkit pack release PACK --wip --folder Market`, or `--models` with their names. It holds
those models' files, the license, the README and the manifest, without the showcase scene and the effects. The
ZIP is named `…_v1.1-wip-partial.zip`, README.txt opens with "ONLY PART OF THE PACK" and the names of
the models it leaves out, and `manifest.json` has them in `partial`. A real release always holds
every deliverable, and is compared with the last real one.

`manifest.json` records the version and lists every file with its size and SHA-256,
the model, version and pack file it came from (for an atlas, the GLBs it was taken
from), and each piece's source and provenance. Animated pieces also list their clips
with their length and whether they loop, and root-motion clips their `rootMotion`:
the distance and the travel in the GLB's Y-up metres. Characters on the standard
humanoid have `"skeleton": "humanoid"`. `README.txt` names the clips beside each piece
(with "root motion 0.76 m forward") and explains that GLB and FBX carry no loop flag,
so buyers set looping clips to loop on import; with humanoids or root motion it also
lists the shared bones and says how to take Root's travel as root motion or drop it. ZIP entries are in byte order and dated by the newest piece version.
The showcase GLB and picture are generated anew for every full build.
A fresh conversion can change Blender's FBX metadata and a fresh render can change pixels.
The manifest records the size and hash of each file as written.

**History** lists every build, newest first: its version, date, size, the ZIP's
SHA-256, and each piece's version and GLB hash, marked new or updated against the
release before. **Show in folder** opens the file while it is still where it was
saved. Old releases are not rebuilt; keep the ZIP you uploaded, and backups keep
every version.

**New release** and **History** show changes to collision since the preceding release.
`catkit pack check` lists them in `collision.changes`, with `before` and `after` for
each piece. They include the shape, its dimensions in metres at rest, the number
of triangles or hull points and which parts move. Changing a collision setting
alone can mark a piece updated. Older History entries without collision data
still compare revisions.

On a large pack, `catkit pack check` shows the first few names per shape and counts
the rest. When the list of shapes, names or changes is shortened, `collision.report`
points to a JSON file with every group under `shapes`, each with its full `models`
list, and every collision change under `changes`. The job keeps the file for a day.

**Store images**, between them, renders the cover, grid, turn and piece images for the
store page; see [Itch images](#itch-images).

The agent's `prepare_release` tool runs the same check and returns the blocking
problems and warnings for each piece; it doesn't build.

### Collision

Every piece's GLB in a release gets collision, so it has physics in Godot with no
manual step. It ships as the `OMI_physics_shape` and `OMI_physics_body` glTF
extensions, which Godot 4.7.2 imports as a `StaticBody3D` with a `CollisionShape3D`
for a static piece, both in the editor and with `GLTFDocument` at runtime. Godot's
`-col` name suffixes only work in Godot's editor import, and every other engine would
draw those meshes. Other engines ignore the extensions, so they see
empty nodes: one `Collision` node, and for a jointed piece one `<part> collision`
node under each moving part, which moves with it. A hull or triangle mesh lives
in a glTF mesh that no node draws. The revision in the pack is unchanged: `src/main/glb-collision.ts` adds the
shape when a release is built, after [each moving part became one node](animation.md#jointed-animation), so a GLB in a release differs from its revision, and
`manifest.json` and History hash the one in the ZIP. FBX and Blend files have no collision.

In `manifest.json`, a piece's `triangles` counts what its GLB draws, without collision.
`materials` counts the distinct materials that geometry uses. `parts` lists each named
mesh node once in GLB node order, including repeated names. A node with several
materials still has one entry. Its `collision` names the GLB node of each shape: `node` beside `shape`
for the parts that never move, and in `moving` a `node` with the `part` it follows, such as
`"leaf collision"` and `"leaf"`. A skinned piece's body follows no part, so it has no `part`. Godot
writes `_` for characters its node names can't hold, such as a point.

By default the scene root takes the file stem. In `crate.glb`, a part named `crate` becomes
`crate_part` so Godot keeps the root named `crate` instead of numbering it `crate2`.
If `crate_part` is taken, CatKit tries `crate_part2`, then `crate_part3` and so on.
Bones and the saved revision keep their names. Look up released mesh nodes by the
final names in the piece's `parts` list.

To keep part names instead, use `catkit pack edit PACK --keep-part-names` or `update_pack` with
`keepPartNames: true`. The root becomes `crate_root` (or `crate_root2` if taken).
The manifest lists each piece’s `rootName` alongside its `parts` in this mode.
Use `--no-keep-part-names` to restore the default.

Blender files hold their pictures and any font their text uses, and no folder of your computer. Check
that the font's license lets you share it, or turn the text into a mesh first.

CatKit picks the shape by filling a 32-cell grid along the piece's longest side, counting
everything the outside can't reach as solid:

- **Box:** the piece fills at least 85% of its bounding box, or is flat.
- **Triangle mesh:** ground, meaning at least 1 m across and no taller than a quarter
  of its width and of its depth, which should follow its surface. Also any piece that
  fills less than 60% of its convex hull, such as an open bin or a gate, since a hull
  would block its openings. It keeps at most 4,000 triangles, merging vertices on a
  grid when it has more, and can only be static. Its faces collide from the front only.
- **Convex hull:** everything else, with at most 64 points.

Cutout cards (grass, leaves, vines on a `CatKit cards` material) are left out of fitting, so a
tree's shape comes from its trunk and **Collision** says it was fitted without them; a piece
of nothing but cards, such as a grass tuft, gets none. A shape picked by hand covers
everything, and the pack check holds a fitted shape to what it was fitted to.

Pieces that move get collision that stays right while they move:

- **Jointed pieces** (see [Jointed animation](animation.md#jointed-animation)): a node moves when
  some clip's keys take it off its rest pose. Each such node gets one shape for its
  part and every part riding on it that no clip moves by itself, such as a door's leaf
  with its handle. The shape sits on a node under that part with no OMI motion, so Godot
  imports it as a `StaticBody3D` under the part's node. Parts no clip moves, such as the
  door's frame, share one static shape as above. A moving triangle mesh could end up with
  something inside it, so a moving part that would get one gets its convex hull instead. A part some clip scales to nothing, to pop in or vanish,
  gets no shape, and neither does what hangs from it: its body would have no size.
- **Skinned pieces** (see [Skinned animation](animation.md#skinned-animation)): one capsule on a
  kinematic body at the root, sized from the rest pose, with the skinned mesh where its
  joints carry it and anything attached to the skeleton. It is as tall as the piece;
  its radius is the median, across 16 horizontal slices, of how far the piece reaches
  from its upright axis, so arms held out in a T-pose don't widen it. When that radius
  is more than half the height, as for a long quadruped, the piece gets its box
  instead. It gives a character a body, and doesn't follow the limbs.

A moving part's body is static because it has to be in the right place whatever moves the
part. Measured in headless Godot 4.7.2 with a door and a lift, moved by a clip, by code and
with the whole model moved, under both of its physics engines:

| Body under the part | Where it is | What it carries and pushes |
| --- | --- | --- |
| `StaticBody3D` (no motion) | With the part, always | Characters on a lift. A resting `RigidBody3D` under GodotPhysics, not under Jolt |
| `AnimatableBody3D` (`kinematic`) | Where the part was at first: an open door still blocks | Nothing |
| The same, with Sync to Physics off | With the part, always | Both, except that GodotPhysics leaves a resting body in the air when its lift goes down. The format can't switch it off |
| `AnimatableBody3D` as the part's own node | Left behind when the whole model moves, or code moves the part between physics frames | Both while it is right, but Godot drops the part's mesh |

`PhysicsServer3D.body_set_mode` with `BODY_MODE_KINEMATIC` makes the static body behave as
the third row does, and the release's README gives that line. A skinned piece's body stays
`kinematic`: a game moves a character inside a `CharacterBody3D`, and a static body that came
along would throw that character across the level.

Pieces whose geometry can't be read, such as compressed meshes, get none, and so do
ones that already carry these extensions.

**Collision** in the model inspector's Release section shows what the piece gets,
naming each moving part's shape, and overrides it (box, convex hull, triangle mesh,
none, or back to fitting automatically); the agent does the same with `collision` on
`edit_model`. Box and convex hull apply to every shape the piece gets, moving ones and
a skinned body included; triangle mesh applies to the static parts and gives moving
ones their hulls. The setting isn't part of the
revision, so changing it needs no new review. To tune the thresholds, they are constants
at the top of `glb-collision.ts`.

### Concurrent saves and interrupted writers

CatKit and Eve serialize each pack's manifest edits with a shared lock before
reading the pack, so independent edits do not overwrite each other. Saves
wait up to five seconds for a busy pack. While other saves keep taking the pack in
turn, a save waits on, until five seconds after the latest of them took it (ten
seconds at most), then reports an error rather than overwrite another writer. The error's code is `busy`
(exit code 6), and it says whether the writer still runs. Retry the edit when the other operation
finishes.

A crash can leave a lock behind. The lock file names its writer's process ID and
machine and, on Linux, when that process started, its PID namespace, its time
namespace and the boot; its last line, `end=1`, shows it was written in full (a
filesystem without hard links, such as exFAT or some network shares, writes it in
place, and a lock cut short is never judged). A save that has waited the full five
seconds clears the lock itself when that writer is certainly gone: the process no
longer exists, or (Linux) the ID now belongs to a process that started at another
time. A lock from another machine, or on Linux from another PID or time namespace
(a container) or an earlier boot, is never judged, since its ID means nothing here,
and neither is a lock that records namespaces when the reader isn't on Linux. After a
save takes the pack it also removes temporary files and clearing guards that dead
writers left beside the lock. Two saves waiting on the same dead writer's lock
clear it one at a time, so neither removes a lock the other has just taken. Locks are
never stolen by age, and a lock whose writer might still be alive stays: a paused
writer might still resume. On Windows and macOS a lock also stays while another process
has the crashed writer's ID. If retries keep reporting **Pack is busy**, close every CatKit
window that uses that library and run `catkit stop`. Then remove only the
`.lock` file named in the error and restart. Do not remove a lock while any writer
is running, and do not delete the pack or `pack.json`. Lock files live in
`packs/.locks/` in the library folder, which `catkit pack list` names. This
recovery removes the lock, not any saved pack data; an edit interrupted before its
manifest was saved must be retried.

## File formats

`library.json` names the library's format and `schemaVersion` each pack's. CatKit refuses a newer
one it doesn't know and leaves every byte as it is. Every process that opens a library checks, and
every write into a pack, pictures and conversation memory included, checks again while it holds the
pack's lock. So an update that changes the format must write the new marker first and then convert
each pack under that pack's lock: a CatKit that was open before then can't write a pack by the old
rules.

A missing file is a new one, and a damaged one is an error that names it: CatKit never replaces
`library.json`, a `pack.json`, `settings.json`, `paid.json` or `providers.json` that it can't read. Nothing
paid runs while `paid.json` is damaged. Packs that can't be read are listed in **All packs** and by
`catkit pack list`.

A pack's conversations are in its `pack.json`, not in files of their own, so one save covers both.

CatKit writes a pack's files beside their places and moves them there once they are whole, so a full
disk or a killed process leaves no half of one. What a killed process was writing, such as
`pack.json.4821-1f0c9a3e-77b2d410.tmp`, is left out of backups and removed when a later process
first saves the pack. A file named for its contents, such as a module's version, is compared with
them before it is used again, and written again if it is damaged.

Module names and the folders you sort models into must work as file names on Windows, macOS and
Linux: CatKit refuses `aux` or `con` when you choose it and suggests another, so every pack can be
backed up and restored anywhere.

## Backups

**Pack ▸ Back up** saves all of a pack: every model and module version, sources,
references, captures, palettes, conversations, release History and files that old links
use. It leaves out provider settings and agent sessions, and names no folders of your
computer: a path in a conversation or a check report has your home folder as `~` and
CatKit's data folder as `…`, and History keeps a release's file name but not where you
saved it. Use **Releases** to share assets. Keep backups outside the pack's own folder.

**Pack ▸ Restore from backup** adds the backup as a separate pack and leaves the original
alone. Restored conversations keep their history and start new agent sessions. A backup
can come from anyone, so before writing anything CatKit checks the names, sizes, IDs and
the pack's own file, that everything the pack needs is there, and that your disk has room.
It checks each file against the backup's checksums as it unpacks it, and each GLB for
[files outside itself](providers.md#generating-by-hand), and for parts that hang from
themselves or draw more than 50 million vertices and triangle corners, which would take too
long to open. The pack joins your library once all of it is there. A backup made by a newer CatKit says so. Restoring runs no code.
Rebuilding runs the pack’s Python with your permissions, so check a stranger's scripts and
shared modules first.

Both work a file at a time on a thread of their own, so the window stays usable, and only
your disk limits a pack's size. Over 4 GB or 65,534 files the ZIP is a ZIP64, which
current unzip tools read. A FAT32 drive can't hold a file over 4 GB; use exFAT. If a
backup is cancelled or fails, or you quit CatKit, no half of one stays, and an earlier
backup of the same name is untouched. Quitting waits up to 30 seconds for that, however
often you ask. An export never replaces a file you weren't asked about: if one of the same
name appears while CatKit works, it stays and the export says so.

A backup is about as large as the pack on disk. Most of that is each version's `.blend`
file and review pictures, so it grows with every version you save, not with the number of
models. Deleting a model doesn't delete its files.

## Itch images

**Releases ▸ Store images** renders the images an itch page needs with CatKit's own
renderer, from the pack as a release ships it: every deliverable piece with a GLB at
its selected version, in pack order, and the showcase scene. Ready status and the
license don't matter to pictures, so it works before the pack is releasable; an empty
showcase scene or a missing HDRI stops it.

```text
cover.png          630×500, the showcase scene from its saved camera, with its effects
grid.png           1920×1080, every piece on one backdrop, in pack order
spin.gif           630×500, one 4-second turn around the showcase scene, under 3 MB
pieces/<name>.png  1080×1080, each piece on the backdrop
itch-images.json   the pack name, and which image is which piece
```

**Render store images…** asks where to put them and saves into a folder there named
after the pack, such as `FantasyTownStudy_itch` (`CATKIT_SAVE_DIR` in development, as
other exports). It renders out of sight in a viewport of its own: your view, selection
and camera stay as they are. Close the dialog and keep working; a card above the
status bar names the image being rendered and counts them, with **Cancel**, then
**Show**. A cancelled or failed run saves nothing. A rerun into the same place replaces
the whole folder, so one holding anything but an earlier run's images, such as a store
description or a ZIP, is refused. A pack where two pieces would take the same file
name is refused too, since one would be missing.

The cover is the showcase scene exactly as a playground capture from its saved camera
shows it: path traced, with its HDRI, bloom, colour grading, depth of field,
particles and extra lights. Only the editing grid is left out, as the release's scene
has none. Piece images keep the ZIP's folders and file names. Each piece is scaled to
2.5 m so every piece looks alike, and seen three-quarters from the front right on a
slate floor, under a warm key light from the front left and a cool fill, with a
vignette. The grid stands every piece on that one floor, each scaled into its cell
and seen by one orthographic camera, so there are no seams between them. Pieces and
the grid are path traced too, which gives them soft contact shadows. The turn circles
the saved camera's target from 2.4 times further back and 40° up, starting on the
saved camera's side; depth of field keeps its focus on what the saved camera focused
on. Its 36 frames are rasterized with the still view's 16-frame supersampling, since
tracing each would cost minutes. The GIF uses one palette for every frame, `gifenc`
1.0.3 encodes it in a worker, and it loops. It is kept under itch's 3 MB limit by
using fewer colours, then every other frame, if needed, and the run fails if it still
isn't. Without WebGPU there is no path tracer, so the stills are rasterized and pieces
have no contact shadows.

On a fast desktop GPU, the four sample pieces and a seven-object dusk scene took 27
seconds: 4 to 5 seconds for each traced piece and the grid, 2.5 for the cover, 1.5 for
the turn's 36 frames and half a second to encode the GIF and save. GPU renders are not
byte-identical between runs.

## Godot pack check

**Check pack** in the app bar imports the selected version of every ready model
into headless Godot and saves a JSON report in the pack's `checks/` folder. Agents run the
same check with `prepare_release { godot: true }`, or `catkit pack check --godot`. Backups
include these reports. The report records the date, the Godot version, and each
piece's version ID. For each piece it lists import errors, triangle and material
counts, dimensions, base height, footprint centre, and whether the piece seems to
be lying on its side. A piece over its triangle budget fails. Models that are not ready are listed as skipped, grouped by
reason with their thumbnails. The dialog lists failing and warning pieces first and
folds the passing ones away; an issue shared by several pieces shows once above the
table with those pieces' thumbnails.

- **Fails:** import errors; the lowest point more than 1 cm from the origin; the
  centre of the X/Z bounds more than 1 cm from the origin, unless the model is a
  declared pivot; a [collision shape](#collision) Godot did not import, or a moving
  part's shape that strays from its part while a clip plays.
- **Warns:** a largest dimension outside 5 cm–100 m, which usually means a wrong
  export scale; a side offering a clearly larger flat contact than the base, which
  suggests the piece is lying on its side; collision shapes whose bounds together are
  more than 2 cm or 5% of the piece's largest dimension off the mesh's at rest (for a
  skinned body's capsule, only its height), or a moving part's shape that far off what
  it covers. There are no per-piece size targets.

`prepare_release` counts the pieces that failed and says why for the first twelve. It names up to a
hundred more, and gives the path of the saved report, which has every reason for every piece. A piece that hangs, flies or turns
elsewhere fails until its model declares that as its `pivot`, described below; the result says how.

Godot measures each piece's GLB as a release ships it, with its collision added. A
static shape must import on a `StaticBody3D`. A moving part's shape must import on one
under that part, named after it. Godot finds that part's mesh by name and measures where
its physics has the shape, not only where the node is, against it at every sample of every clip it plays (13 from start to
end, so the start, middle and end among them): it must stay within 5 mm and 0.5° of
where it sits on the part at rest. That alone would pass a shape that follows from the
wrong place, so each moving shape's box at rest is also held to the box around what it
covers. A skinned body's capsule must import on an `AnimatableBody3D`.

Godot plays every clip of an animated piece from start to end, posing the parts on
their skeleton, and records how far they move and turn and the lowest point they
reach. The check converts the piece's FBX copy first if it has none, and plays the
FBX's clips too. It fails a clip that is missing from either file, moves nothing,
or reports errors while playing, and an FBX that cannot be made or imported. It
warns when a clip takes a part more than 2 cm below the ground or lasts a different
time in Godot than in the GLB. Each clip starts from the rest pose, since Godot drops
tracks that only hold a bone at rest and would otherwise leave it where the last clip
ended. It records how far each clip moves the standard humanoid's Root, warns when
Godot's travel differs from the GLB's by more than 2 cm, and fails an FBX copy whose
travel does.

Pieces that declare the standard humanoid skeleton are held to it here too, and with
two or more of them each plays the next one's clips (the last plays the first's), as an
engine shares clips between characters on one humanoid: every bone's rotation as the
other's clip keys it, and only Root's and Hips' positions, scaled by the ratio of the
two characters' hip heights. It fails a piece that lacks the other's standard bones,
hangs one from another parent, rests one more than 1° turned, or meets a clip keying a
bone it lacks, and warns when the borrowed clip puts the piece's lowest point more than
3 cm (or 3% of its height) from where its own version of that clip does, or when it
lacks clips the other has. The dialog lists each humanoid's borrowed clips and how close
its lowest point came. That catches feet sinking or floating; it doesn't measure a foot
sliding, which a borrowed walk does a little when the two characters' legs are different
shares of their height.

A model meant to turn or mount somewhere other than its bottom centre declares that
in its acceptance criteria as `pivot`: which point of its bounds sits on the origin
along each axis (`min`, `center`, `max` or `any`, on Blender's axes), with why. A door
hinged on its left edge is `x: min`; a wall lamp is `y: max, z: any`; a lantern hung
from its top is `z: max`; a wall kit piece is `x: min, y: min` on the corner its kit
shares. The check then fails the piece if that point is more than 1 cm from the
origin, rather than holding it to the bottom centre. The automatic checks after every
build report the same as errors, so a wrong pivot gates ready. An undeclared pivot off
the bottom centre stays a note there and a failure here.

A modular kit piece also declares `grid`: the kit's cell size in metres along each axis
that tiles, such as `x: 2, z: 3` for a wall, leaving its thickness out. The piece must span
a whole number of cells on those axes, within 2 mm, so pieces placed at whole cells meet
without gaps. A piece with a declared pivot or grid isn't warned as lying on its side, since
a door or a wall is meant to stand on its narrow edge.

The check refuses to run unless `godot --version` prints exactly
`4.7.2.stable.official.ed1daf0bf`. `CATKIT_GODOT` overrides the executable. Godot
runs with a temporary project and temporary user data, so it never touches your
Godot settings.

## Reusing placed pieces

The manifest gives each piece's named spots in model space. The showcase JSON also
lists visible instances of shipped pieces under `objects`. Each has an `id`, a
ZIP-relative `glb` path, world `position` in Y-up metres, XYZW quaternion
`rotation` and uniform `scale`. An optional `attached` names the parent instance
by `to`, the parent's `spot` and the child's mating spot `with` if used.
The transforms already place the pieces, so apply them once. Hidden and scene-support
objects have no entry. A link to an omitted object is left out. Fit warnings on
the showcase scene appear in the release check.

## Ground pieces

A ground tile gets a box for flat or solid ground and the original triangles
for uneven terrain. A hull would close over dips, so the only other collision setting
that applies to a tile is `none`.
For a square height field, the manifest piece carries `tile.size` in metres,
`tile.quads` per side, `tile.edges`, integer `tile.heights` in sixteenths of a
metre and `tile.kinds` with one material name per quad. Rows start at the front
(+Z in glTF) and columns at the left (−X). If the mesh cannot be represented
exactly, the piece has `tileOmission` instead of `tile`. It explains the cause, such as
uneven vertex spacing, multiple heights at one point or two materials in a cell.
Use the GLB triangles for the surface in that case.

## Particle effects in a release

Each nonempty set ships unchanged as `effects/<set>.fx.json`. The [version 1 format](effects.md) defines playback. For a whole pack import, `Blend/.gdignore` keeps Godot from trying to run Blender on the editable sources. Use the models in `GLB/`. The manifest's `effectSets` lists the set name, version, file and effect names with their scenes. The showcase settings list effect positions in metres and attachments by object ID and socket name. Attachments to hidden or omitted objects stay out of the release.

Copy the whole effects folder anywhere inside a Godot 4 project. Scene paths are relative. Instantiate `effects/<set>/<effect>.tscn` where you want the effect. Each scene uses the same `godot_effects.gd`. It starts on entering the tree. Set velocity and wind in world mm/s, amount in thousandths and tint on the node. Supply velocity for a fast mount, or its births bunch up once a tick. Streaks, ribbons and other shapes near the camera stay within width limits you can change on the node. Move the node to move the mount. Call `start(play_number, size)` to restart with a different sample or scale, and `stop()` to let living particles die out. Toggle Playing off and on to fire again. Size restarts a playing effect. To follow a moving object, parent the effect to it or its socket, +Y up and +Z forward. Old trail points stay in world space. See the [playback guide](../guide/effects.md#play-a-release-in-godot-4).

# Animation

## Jointed animation

Models built from rigid parts can have named animation clips, such as walk, hit
and die, that turn, move and scale the parts at their joints. Nothing is skinned:
each part keeps its shape. The `jointed-animation` skill teaches the agent to give
each moving part its own object with the origin at its joint, parent it to the part
it hangs from, and describe clips in create/refine code:

```python
catkit_add_clip("walk", {
    "wing_l": [(0, {"rotate": (0, -30, 0)}), (0.25, {"rotate": (0, 30, 0)}), (0.5, {"rotate": (0, -30, 0)})],
    "body": [(0, {}), (0.25, {"move": (0, 0, 0.03)}), (0.5, {})],
}, loop=True)
```

Keys are seconds and poses relative to rest, in Blender's axes, and snap to whole
frames at the scene's frame rate; a clip whose length that rounds says which length was
asked for. A looping clip must end where it starts, or a whole turn
from it: windmills and wheels key 0° and 360°. A joint's rotation is keyed as angles, so
it simply turns; a skeleton's bone has quaternions, which can't tell 360° from 0°, so a
turning bone gets keys at most 90° apart. Both GLB and FBX sample every frame. Clips are
saved in the scene, so refinements keep them; `catkit_clips()`,
`catkit_remove_clip(name)` and a repeated `catkit_add_clip` read and change them.
Before export the job builds a hidden armature, `CatKit rig`, from the part
hierarchy: one bone per part at its origin, pointing along +Y so joint axes are the
scene's axes, each part parented to its bone, and one action per clip on its own
muted NLA track. A looping clip's curves are cyclic, so Bezier keys keep their
speed through the seam instead of easing to a stop at it; a part keyed over only
part of the clip holds its first and last poses around its keys. The scene stays at
rest, which is what geometry reports, previews and Godot measure. Every job removes
the rig before the asset code runs, so the code always sees plain parented parts.
The `.blend` source keeps the rig and its tracks.

In the pack's GLB a part is therefore two nodes, its mesh `Lid` turned back by 90° from the
bone `Lid_joint`, and engines import them as a skeleton. A GLB that leaves the pack, in a
release, an export or the Godot check, has one node for each part instead, `Lid`, with the
transform it was modelled with: `mergeGlbParts` in `src/main/glb-parts.ts` merges the two and
rewrites the clips to match, so a game can play them or turn the node itself. Importing such a
GLB gives it the joints back. A piece whose skeleton bends a mesh keeps its joints, and so
does every FBX, whose takes need the armature.

The GLB has one animation per clip, named after the clip, with
`extras.loop` recording whether it loops; glTF has no loop field. Clip names come
from the NLA tracks, so an action called `walk` elsewhere in Blender cannot rename
one. FBX conversion writes one take per clip with the same name, and refuses to
write an FBX that would lose a clip; clips on objects other than one rig, as in some
imported GLBs, cannot be converted.

In the **Model** view, an animated model shows its clips at the bottom left. Click
one to play it: looping clips repeat, the others play once and hold their last
pose. **Rest** returns the parts to rest. A timeline under the clips plays and
pauses, scrubs with the time and frame number, steps frames (also ← and → while
the viewport has focus), plays at 0.1× to 2× and loops on demand. The clip's keys
are ticks on the scrubber; the frame rate is the slowest common rate its keys land
on. **Blend** crossfades the clip into another over 0.1–0.5 s with three.js's
`crossFadeTo`, as a game blends run into jump. By default the fade starts so the
first clip has just finished as it ends; **From** starts it at the current frame
instead, like an input mid-stride. The blend lasts until the second clip ends and
the fade is complete, and the fade is the hatched band on the scrubber. **Ghosts**
show see-through neutral copies of the model 2, 4 and 6 frames before (lighter)
and after (darker) the current one. They keep cutout textures' alpha and hidden
parts hidden, and the wireframe, the rig, the framing and Annotate's probe ignore
them. **Rig**, beside **Wireframe**, draws the model's bones as Blender's
octahedral bones in front of it, each from its parent's joint to its own, and they
follow the clip. It is off for models without a chain of bones.
**Export WebM** (the clapperboard) records the timeline as a WebM video, VP9 where the
system can encode it, from the current view at the viewport's size and without
ghosts. Blends are included. Frames are encoded with WebCodecs through Mediabunny,
each at the clip's frame rate with its exact timestamp and every anti-aliasing
sample, so the video plays at 1× however long a frame takes to draw. A looping
timeline repeats whole cycles for at least 3 s, without the closing frame, so the
video loops cleanly; one that plays once holds its last pose for 0.5 s.
The timeline's time is its only state: each frame poses the model at it from
scratch, so scrubbing, stepping and playback agree. A new version of the model
picks up where the timeline was, and the speed carries over to other clips and
models. For a root-motion clip the timeline shows how far Root has travelled of the
clip's whole travel, and the clip's tooltip gives the travel. `play_model_clips` turns ghosts off and plays every clip in the
same viewport for the agent and returns one row of frames per clip from a fixed
front three-quarter camera in a neutral light, with measurements: how far parts move and
turn (a whole turn says 360°), the
lowest point relative to the ground at rest, how far a standard humanoid's Root
travels (`rootTravel`), and for loops how far the last pose is from the first, relative
to Root, so root motion is not a jump. Turns follow the rotations of each part and
its parents, so stretching a parent along one axis does not change the angle. Afterwards the viewport plays each clip once, looping ones twice,
for the person watching. Setting an animated model ready runs this playback first.
A clip that moves nothing, animates missing parts, jumps when it loops or takes a
part more than 2 cm below the ground keeps the model in progress. When the viewport
can't play the clips, such as with CatKit closed, the review is unavailable rather
than a revise: it records no verdict, says why and is marked `unplayed`. Clips must be
played before a model can be ready, so it stays in progress even when the agent setup
lets an unavailable review mark models ready; the same holds when the review stops
earlier, such as a failed render. Only skipping review for a task marks it ready unplayed. The independent reviewer sees the frames beside the renders and judges
whether parts stay joined and each clip reads as its name.

## Skinned animation

A mesh that bends, such as a worm, a tail or a character with elbows and knees,
moves with a skeleton instead. The `skinned-animation` skill teaches the agent to
describe one in create/refine code and name the meshes it bends:

```python
catkit_add_skeleton({
    "hips": {"head": (0, 0, 0.5), "tail": (0, 0, 0.6)},
    "thigh_l": {"head": (0.1, 0, 0.5), "tail": (0.1, 0, 0.27), "parent": "hips"},
    "shin_l": {"head": (0.1, 0, 0.27), "tail": (0.1, 0, 0.04), "parent": "thigh_l"},
}, meshes=["body"], attach={"sword": "hand_r"})
```

Bones are in metres on Blender's axes. `catkit_add_clip` keys bones as it keys
parts: poses relative to rest, turning about the scene's axes at the bone's head,
so the same numbers mean the same motion whichever way a bone points. Bones scale
evenly only. `attach` carries rigid objects, such as a hat or a weapon, on a bone
together with their children; they can be keyed like jointed parts as well. A
skinned mesh can't have a parent or children, and no object may share a bone's
name. The skeleton is saved in the scene beside the clips, and
`catkit_skeleton()` and `catkit_remove_skeleton()` read and remove it.

The skeleton's bones join the parts' joints in `CatKit rig`, and each named mesh
is bound to them. A mesh with vertex groups named after bones uses them as its
weights; any other gets Blender's automatic weights. The asset code never sees
the binding: every job unbinds the meshes first, removing the automatic weights
so they are made again from the current shape, and keeping the vertex groups the
code made. The create/refine report counts the skeleton's bones, meshes and
attachments, and warns about vertices no bone moves, which automatic weights
leave on separate pieces, overlapping or inside faces and holes, and about meshes
that are neither skinned nor attached, which stay still while the skeleton
moves.

The GLB has a skin on each bound mesh, with at most four bone influences per
vertex, and its clips play in CatKit's viewport, `play_model_clips`, ready review,
the FBX copy and the Godot pack check like jointed ones. Those measure how far
bones move and turn, and how low the bent mesh reaches.

### The standard humanoid

Humanoid characters don't get bones of their own. `catkit_add_humanoid(joints,
meshes=[...], attach={...})` builds CatKit's one humanoid skeleton to the character's
proportions from its joint positions (the left side; the right mirrors it): Root,
Hips, Spine, Chest, Neck, Head, and Left/Right Shoulder, UpperArm, LowerArm, Hand,
UpperLeg, LowerLeg, Foot and Toes, 22 bones. These are the names and hierarchy Unity's
humanoid, VRM 1.0 and Godot's `SkeletonProfileHumanoid` share, checked against all
three (`agent/SKILL_SOURCES.md`), without their optional UpperChest, eyes, jaw and
fingers; Root is Godot's, on the ground at the origin, deforming nothing. The rest pose
is a T-pose facing −Y in Blender (+Z in the GLB), and every bone points exactly its
way (spine up, arms out, legs down, feet forward) whatever the proportions, so every
character's bones rest with the same rotations and one character's clip plays on
another as it is. The skeleton is saved with `"standard": "humanoid"`.

A model declares `acceptance.skeleton: "humanoid"`, and the automatic checks after
every build read the GLB's skin against the standard (`src/shared/humanoid.ts`):
missing or misnamed bones, a wrong parent, rest axes more than 2° off, the Left bones
on the right, Root off the origin, or joints off the T-pose (a limb's next joint more
than 15–25° off its bone, 60° for the foot's slope to the toes) are errors that gate
ready.

`catkit_leg_pose(side, ankle, hips=None, root=None, foot=(0, 0, 0))` solves a leg of
the standard humanoid for planted feet: the UpperLeg, LowerLeg and Foot poses that put
the ankle at a scene position under those Hips and Root poses, the knee bending
forward. The `humanoid-characters` skill keeps a pack's clips in one pack module,
`moveset`, whose idle, walk and wave are computed from the skeleton of whichever
character runs them (stride from leg length, hips height from where the legs reach),
so a tall adult and a chibi share one moveset with their feet on the ground.
`tests/blender_clips_test.py` runs that module on two characters of very different
proportions; their GLBs are the `humanoid-adult.glb` and `humanoid-chibi.glb`
fixtures.

**Root motion** is ordinary animation of the Root bone, which glTF and FBX both carry.
A looping clip may end with Root somewhere else (only on the standard humanoid; on any
other skeleton it is still an error), its Root curves repeat with their offset, and
the create/refine report gives each clip's `rootTravel`. Everything that measures
clips compares a loop's poses relative to Root and reports how far Root travels;
releases record it.

## Imported rigs

A character that arrives rigged, such as a Mixamo or Tripo GLB, keeps its own
armature, and `catkit_add_clip` can't key its bones. The `imported-rig-animation`
skill keys them with Blender actions in `blender_refine_model` code instead, through
a small helper the agent saves as a pack module: poses in the scene's axes and
metres, converted for each bone whatever its local axes or the armature's
centimetre scale, one action per clip on its own muted NLA track.

Any armature the asset brought exports by NLA track, as CatKit's own rig does: one
animation per track, named after it, including the clips the import put on tracks,
and nothing once its tracks are gone. Each job starts with no clip active on such
an armature, so the asset code and the reports see it at rest. An action with a
`catkit_loop` property gives its clip the loop flag, which comes back from a GLB's
animation extras on import, and the create/refine result lists these clips as
`rigClips`. A GLB is imported at the
rate its clips were sampled at, read from their key times (Mixamo's 30 fps), so a
clip keeps its length and its loop instead of ending between two frames of the
default 24, and it is exported starting at 0. Model checks measure a skinned
mesh where its joints carry it, as glTF does, so a centimetre armature under a
0.01 scale measures in metres.

`catkit_add_bone_chain(rig, parent_bone, points, mesh=None, name="Chain", names=None,
weights="auto", radius=None, part=None)` is a job helper (`scripts/blender_clips.py`,
available in create, refine and query jobs) for a part that should swing, such as a tail,
ears or hair. It adds one bone per pair of `points` (scene metres, so a rig in
centimetres under a 0.01 scale works unchanged) under `parent_bone`, with names unique on
the rig (a clash, with or without the `mixamorig:` prefix, becomes `.001`), and returns
them. `weights="auto"` hands the vertices within `radius` of the chain to its bones by
position along it, blended with their old weights so the root stays with the parent;
`"chain"` hands over every vertex `part` picks; `"none"` adds the bones only. Touched
vertices end with at most four influences summing to 1; no other vertex changes.
`tests/blender_bone_chain_test.py` covers it.

`catkit_mesh_part(mesh, seed, within=None, weld=0.0001)` picks such a part as the
connected piece of the mesh around a seed point or vertex. Vertices within `weld` metres
count as joined, since Tripo's GLBs arrive split into a piece per face, and `within`, a
function of a scene position, stops the piece growing into a body it's welded to. The
result works as `part`, counts its vertices with `len()` and gives the bones they ride
with `weights()`.

The skill's `rig_clips` module also adds keys for some bones to a clip that exists
(`add_rig_keys`), solves a leg from its ankle's position for planted feet
(`leg_pose`), lowers the hips where a leg can't reach (`fit_hips`) and rocks a heel
strike on the sole read from the skinned mesh (`sole_roll`). Its pose check reads the
deformed mesh every frame for the lowest point and each foot's sole.
`tests/blender_rig_clips_test.py` runs the skill's own code on a Mixamo-style rig.

`character-animation` covers what to key in any clip (timing, weight, arcs,
overlap, planted feet, loops and export), and `platformer-moveset` a platformer
hero's moves, with timings measured from the Super Mario 64 decompilation.

## Facial expressions

A character that blinks, talks or emotes has named expressions: morph targets a game
sets to any weight, mixes and keys in clips. The `facial-expressions` skill teaches both
tools.

**Painted features** use `catkit_face_layer(head, rect)`. Paint can't bend: squashing the
surface under a painted eye shreds the lash line and crumples the cheek. So each state,
such as a lid or an open mouth, is its own patch, cut from the head's own front faces and
painted in the head decal's coordinates into one cutout atlas. The cut runs parallel to the
surface whatever its shape, where a sampled grid lets a faceted head's ridges through, and
costs triangles in step with the head. At rest it lies under the
skin, tilted so one edge is shallow; its morph target lifts it straight out, so it wipes
across from that edge. Sliding it across a curved head instead would cut through the head
and pop out at the end. `patch(names, box, shapes, grow)` adds one, in several expressions
if it is shared, and a shape's colour `"skin"` is the head's own colour around its box.
`save()` returns the mesh to attach to the head bone, and replaces an earlier one of that
name.

**Modelled features** use `catkit_add_expression(mesh, name, regions)`, which moves soft
regions in the scene's metres. `catkit_add_vertices` adds vertices where it has too few;
the report warns under 12. glTF export bakes a modifier stack into a new mesh, which has no
shape keys, so a job with both fails, naming the modifiers. Soften and bake first.

`catkit_add_clip(name, keys, loop, expressions={"blink": [(0, 0), (0.08, 1), (0.17, 0)]})`
keys weights beside parts and bones, or alone. Each clip's shape key curves live on a
muted NLA track named after it, which the export merges with the rig's track of that name.
Blender needs help in three places, each covered by tests:

- The glTF export reads each key's value after a frame change, but the animation system
  still evaluates the tracks as they were last synced, which writes the first clip flat and
  can give a later one another clip's keys. `catkit_follow_expression_tracks` sets the
  values itself from whichever track is unmuted.
- The FBX exporter takes one take per object's strip and knows nothing of strips on shape
  keys. `scripts/blender_convert.py` adds a still rig strip for a clip with only
  expressions, and a frame handler sets the keys for the take being written.
- The glTF importer leaves an empty behind for a skinned mesh whose morph weights animate
  and names the mesh after its data, which `catkit_restore_skinned_names` puts right.

The WebGPU path tracer builds its BVH from a geometry's own vertices and ignores morph
targets, so a posed expression would go back to the rest shape once the traced image took
over. `posedGeometry` in `src/renderer/viewport-path-tracing.ts` traces a mesh with an
expression on as a copy with its weights baked in.

The create and refine report lists the expressions, the vertices each moves and how far.
`blender_inspect_model` with `view: "expressions"` renders the rest pose and each
expression at full weight, up to eight, from one camera on where they move, and a ready
review gets that sheet too. In the **Model** view a row of chips above the clips turns each
expression on or off, and they mix; playing a clip clears them. `play_model_clips` and the
Godot pack check count a clip that only keys expressions as moving, by its highest weight,
and the check fails an FBX copy that loses them. Releases list a piece's expressions in
`manifest.json` and `README.txt`.

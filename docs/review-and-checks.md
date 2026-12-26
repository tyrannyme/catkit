# Review and checks

## Model evidence

The agent can view stored references directly and pass reference IDs to Blender
as texture inputs. Blender revisions retain authored Python and a `.blend` source
containing the job scene, alongside the GLB; pack ZIP exports include those source
files. Each script records where it ran: an empty scene (creations, so the script
rebuilds the model) or its parent's saved scene. `blender_refine_model` takes
`edits`, exact `oldText`/`newText` replacements in the selected revision's script
that each must match once; the patched script reruns where the original ran and
is saved whole, so a one-line fix costs one line instead of a resent script.
Plain `code` runs on the selected editable `.blend` scene instead, retaining its
modifier stack, material nodes, UVs, and packed images (revisions without Blender
source import the selected GLB); with `rebuild: true` it runs from an empty scene
as the model's new complete script. Imported revisions have no editable script. `pack_context` model
details list the scripts back to the latest complete one, with the selected
revision's whole. Every refinement saves a new revision and its parent ID; select
an earlier Version to branch from it. New revisions stay in
progress until reviewed. Rendered
inspection checks a Blender round trip, not compatibility with a target engine.
Creation and refinement return exported-GLB previews by default, avoiding a
separate inspection call for the first review. Additional views remain available.
Use `blender_inspect_model` with `view: "review"` for front, side, back,
perspective and low three-quarter views plus a small silhouette thumbnail in one
GPU render job. The low view looks up under hems, into cuffs and under the chin.
`view: "contacts"` renders up to nine close-ups: first the places the automatic checks
named, then where distant views hide construction defects: open rims such as a cuff, hem or collar with a part
inside, parts crossing a panel, a panel stopping just short of another, coincident faces that z-fight, and palette seams where a ramp restarts
between touching trim. With one or two of them, a last panel shows the whole model. Geometry
only picks where to look; the reviewer judges each panel. `view: "wireframe"`
renders the exported triangles as dark lines on grey clay from the perspective
angle, to show where the triangle budget goes. `view: "world"` shows the model in
[the pack's world](scenes-and-playground.md#shots-and-the-packs-world), at the size the game
shows it. `blender_query_model`
runs Python against the selected revision and returns what it prints, without
saving a revision.

Shaded inspection views and review sheets cull back faces on single-sided materials.
Wireframe shows all the triangles. Checks measure each closed shell separately, even
where two meet at a vertex. For a shell intended to be seen from inside, set
`acceptance.inwardParts` to its part name in a list, such as `["Lining"]`. A patch of
reversed faces still fails. Open sheets have no inherent outside. Inconsistent winding
gets a note, and the front and back views show which side is visible.

To frame one mesh on its own, pass its exact GLB node name to inspect. A group
frames its descendant meshes. For a pose, give the clip and a time in seconds
from the start (zero by default). For example,
`catkit model inspect Display --node "Flag 2" --clip Slide --seconds 0.3 --view front`.
Any single angle, review, portrait or wireframe works. The geometry report covers
the selected meshes at that time. Validation still covers the original file.

## Game camera

Check which details survive at game resolution with `inspect_game_camera`.
For example, to compare two models at three distances in a 640 × 360 game, run

```sh
catkit model game-camera Barrel Crate --pack Market --fov 57 --distances 3 15 40 --to camera.png
```

Each row shows one selected GLB at rest. Columns follow the distances in metres,
measured from the centre of the model's bounds towards +Z. The camera looks
straight at that centre from the front. The field of view is vertical, in degrees.
A model that fills more than the frame gets cropped. The offscreen renderer uses
neutral lighting, nearest texture samples, no mipmaps and no anti-aliasing.
It leaves the scene alone. Lighting and shaders can differ in your game.

`--width` and `--height` set each panel's size in pixels. They default to 640 and
360. A sheet holds up to eight models and six distances, within 4096 pixels on
either side and 4,194,304 pixels in all. Split larger comparisons into batches
to keep each pixel at its original size.

## Compact palettes

To fit 32 colours in a 128 × 64 atlas, use
`catkit_make_palette(dict(catkit_palette, stripWidth=4))` in a Blender build.
This gives each colour four pixels across and keeps the whole vertical ramp.
The default is 32 pixels across. Use the same width throughout a model so its
parts share a material. Narrow strips leave less room for texture filtering in
a game. Check the result at the distances you play at.

## Character portraits

`blender_inspect_model` with `view: "portrait"` shows the front and both
three-quarter views of the exported head in 512 px panels. When the head
uses a single directly connected base-colour image up to 512 × 512, the last
panel shows it with nearest-neighbour sampling. Inspect the atlas alongside
the shaded surface. Unused pixels alone are no evidence of a defect.

Ready reviews add this sheet automatically for a humanoid skeleton, a Head
joint or mesh, common facial expression names, or a character tag. Use the
`character` tag for merged static figures and unusual rigs. The camera follows
vertices weighted to the head or a named head mesh. Without either, it estimates
the frame from the bounds. Check the crop for unusual proportions and poses.

Every portrait needs a `face` result with `forehead`, `brow`, `hairline`, `eyes`,
`nose`, `mouth`, `ears` and `neckSeam`. Each entry says `clean`, `hidden: <reason>`
for an intentionally concealed or absent feature, or `defect: <visible fault>`.
A defect forces revision. A missing or malformed checklist gets one retry within
the JSON retry budget. A still incomplete face review keeps that character in
progress even when unavailable reviews normally pass. Explicit Skip review and
blockouts bypass portrait review. A cached verdict retains the feature findings.

## Independent review

Setting a model ready runs independent visual review against both its saved brief
and the latest user request, including explicit changes to earlier requirements.
The request is captured from the incoming chat message and retained across
compaction; a follow-up, resume or new turn starts a fresh session, so it falls
back to your latest message in the conversation's stored chat. Model-thread requests apply only to that
model; a pack-thread request reaches every model in that pack, and the reviewer
is told it may describe other models and to apply only this model's part.
A verdict is reused only while nothing it judged has changed: the selected
revision, brief, acceptance criteria, model references and latest request. Each
review records a hash of those beside its verdict, so setting ready again on an
unchanged model returns the earlier verdict at once, marked `carriedOver`, and
a new request or brief is reviewed again. A small fix such as a pivot off by a centimetre makes a new
revision but needs no new judgement: when its GLB matches the last approved
revision in everything except one offset applied to every vertex, and the brief,
acceptance and references are unchanged, the automatic checks still run and the
approval carries over with the offset as `moved`, whatever the latest request.
Animated and skinned models always get a new review.

The builder reviews related models together with the `review` tool: up to
twelve model ids, a `scope` saying what changed and what to look at, and
`ready` or `blockout` mode. A pack module fix that rebuilt six
colourways gets one review instead of six. Per model, unchanged verdicts carry
over and the automatic checks run; one reviewer call then judges the rest, each
against its own brief, request and previous findings. Candidates that import the
same pack module versions and export the same parts, triangle counts and size
share construction close-ups. Each gets its own review sheet and any character
portrait. The reviewer can open any candidate's close-ups or
views on demand. Its budget grows by one opened image per extra candidate and a
step or two (six variants: 11 images and 8 steps, against 36 and 36 for six
reviews). The scope is context, not the bar. A defect every variant shares is
reported once in `family` and recorded in each model's defects; a model the
reply leaves out comes back `unavailable`. In ready mode approved models become
ready and the rest stay in progress. `edit_model` with `status: "ready"` or
`blockoutReview` runs the same path for one model.

Every create and refine also runs automatic checks on the exported GLB in the
same Blender job as its preview (or in a short job without a render when the
preview is skipped), and returns `checks`: `errors`, `notes` and the names of
the checks that `passed`. A finding names its parts, the place in Blender coordinates
and the `contacts` close-up that shows it; a model over its triangle limit names its
heaviest parts. Errors are parts that float (touching nothing that
rests on the ground), coincident faces of two colours that z-fight, closed parts
whose faces point inward on a single-sided material, glTF validation errors, and
failed acceptance criteria, a texture with holes cut in it that exports as BLEND, and a
card material that is single-sided or whose texture shows everything or nothing. Gaps between panels, a base off Z=0 or a footprint
off the origin, zero-area triangles and validation warnings are notes, since
they are often intended. So is topology: parts holding at least 4% of a model's
triangles at six times its average density per square meter (round eyes, bolts,
a smile tube; one note with their total, from 500 triangles up), and edges that
join three or more faces, usually inner faces left where shapes were joined. The builder declares acceptance criteria with
`plan_model` or `edit_model`: a material budget, a size with a
tolerance, required parts, parts that must touch or must not intersect,
parts meant to float, and a voxel model's `voxelSize`. With it, triangles off
the axes and vertices off that grid are errors (naming the voxel size they fit,
for a part built at another), diagonal voxel contacts and whole-voxel gaps are
not noted, and the reviewer judges the model as voxel art. Setting ready runs the checks first, reusing the build's
measurements; any error returns `revise` from "CatKit checks" without rendering
or calling the reviewer. When they pass, the reviewer is told which checks
passed and judges look and fidelity. Each model keeps its last four reviews in
the pack; a re-review gets the previous findings as a checklist, says which are
fixed, and judges the images from scratch without seeing the earlier verdict: a
reviewer told to keep its verdict drifts to approving models that blind reviews fail.

Coincident faces are two of different colours that face the same way and lie closer than a game's
depth buffer can tell, about a 2,000th of the model's radius, and that overlap: faces that only share
an edge or a corner are safe. The finding names the two triangles in the
exported GLB, the angle between them and the distance. Faces that cross at more than about half a
degree aren't reported: they flicker in a strip a few pixels wide where they meet. In a
simulated 24-bit depth buffer the strip was one to three pixels from 5 to 40 m away. Two
curved surfaces that cross again and again, such as tubes of one radius, are.

Matching colours can hide flicker in an engine. An exact overlap with matching
colours gets a note because it can still leave dark patches in the render. A
shared edge alone does not count as a patch.

A gap is a panel's edge, or the end of a post, that runs along another part without reaching it. Sides more
than 15° apart are a shape and not a slit, as under a swept fin or between leaves, and so is the air beside
a limb or a block. A backing behind the panels can close the slit. For an intended gap, set
`acceptance.allowedGaps` to pairs of names such as `[["Flag", "Post"]]`. Order does not matter.
Both parts still need support. A part in `separateParts` may float and gets no gap notes at all.

A review that an outside agent or a person judges comes back as pictures. One model brings all of
its own. Several bring a numbered sheet of their review sheets, then their clips, portraits,
expressions and close-ups and the references, each at full size, up to six pictures in all.
`shown` says what each picture is. `notShown` has the rest by view, each with the `review_view`
call that shows it for every model that has one, six pictures at a time, so
twelve models can't flood a context and no picture goes missing unsaid.
For example, `catkit review view REVIEW_ID --view contacts --models Barrel Crate`
shows both close-ups. Leave out `--models` to get all the close-ups in the review.
When more remain, `next` gives the call for the next page. Models that share a
name appear by ID in those calls.

The reviewer is a short agent loop (up to six model calls) that loads the context
it needs. It starts with the candidate's renders, its brief and latest request,
the pack style, its previous findings, up to four references and a text index of
the pack: each model's id, status, family (the name stem, as in
"Chess Set – Neon"), imported pack modules, tags, triangles and size, and the
pack and model references by name. Models and references the brief or request
names, by chat @-tag or full name, are pointed out. Two tools open images, at
most six per review: `view_model` shows another model's review sheet, or one
view (front, side, back, top, three-quarter, wireframe) of any model including
the candidate; `view_reference` shows a reference. The reviewer opens the
candidate's wireframe when the checks note dense parts or inner faces, or when a
triangle budget or the style models make density matter, and fails wasted
triangles only when the model is over its budget or denser than its style models. A model's sheet comes from its
selected revision's own saved review when there is one; other renders are
cached per revision under `reviews/<model>/<revision>-view-<view>.png`, so each
is rendered once. The last call has tools turned off, so the loop always ends
with a verdict. A reply without a JSON verdict, such as an empty stream, is asked
for once more in the same conversation; only a second miss makes the review
unavailable, and both calls' tokens count. Other models inform style, scale and consistency but are not
the bar: the brief, request and references remain the target, only ready models
are approved examples, and geometry that family variants share gets the same
verdict on each.

In ready reviews, the models the pack style, brief or request names, and
approved siblings of the candidate's family, are its style models. The reviewer
gets their triangle range, sizes and dominant base colours (hex with HSV
saturation and value, by surface share, read from each GLB's material colours
and palette texture) beside the candidate's, with colours off their palette
marked. When one is named it must open at least one before deciding; a reply
without having opened one is asked once more. When the brief asks to match the
pack's style, clear deviations from them (saturation or value beyond their
palette, visibly denser geometry, a different bevel or shading language) are
defects, phrased as off-style for this pack rather than as poor quality. Parts
must also be structurally plausible: a roof carried by its supports, beams that
meet instead of clipping, nothing rotated off its support. Review results carry `consulted`, the models, views and
references the reviewer opened (their images are added to `images`), the judge's
token `usage` summed over the loop and `judgeMs`, since it runs outside Eve's
model loop.
Create/refine also return exported triangle, vertex, material, image and dimension
measurements, including when preview rendering is disabled. Khronos glTF Validator
reports format errors and warnings on saved exports. A clean report verifies
format integrity, not artistic quality, construction plausibility or suitability
for animation; those still need review against the brief.

OpenRouter reference generation accepts stored `referenceIds`, saved
`capturePaths`, and `modelImages` (selected GLBs rendered automatically), up to
four inputs combined. It returns the generated pixels directly and saves source
provenance with the reference. Paid generation retains its approval step.

## Triangle budgets

A model's triangle limit is its **effective budget**: the model's own `triangleBudget`,
else the pack's `triangleBudget`, else 25,000. Both fields are optional whole numbers
from 1 to 1,000,000 in the pack file; without them a pack reads with the default.

- **Why 25,000:** it is the top of the polished-stylized range (4,000–25,000
  triangles), so nothing stylized needs more, and it only catches unprocessed output
  such as a Tripo mesh of hundreds of thousands of triangles. A pack that wants a
  tighter limit sets one, say 16,000 for its characters and 2,600 for a platform.
- **Pack budget:** the **Pack** view's Style tab has a Triangle budget field. Empty
  uses the default.
- **Model budget:** the model inspector has a Triangle budget field under the meters.
  Empty uses the pack's. The agent sets it with `triangleBudget` on `plan_model` or
  `edit_model` when a brief states a limit (`0` clears it).
- **Where it applies:** the triangle meter and pack rule, the automatic checks after
  every build (an error over budget, so it gates ready), the Godot pack check
  (fails a piece over it), the Releases warnings, and Tripo's default `faceLimit`
  (the budget, held within the Tripo model's range). `pack_context` and
  `model_complexity` report it to the agent.

## Pack rules and turnarounds

The model inspector's pack rules check the selected version, reading the GLB directly
without Godot or Blender. When every rule passes they fold to one chip that lists them
when clicked; a failing or warning rule keeps the list open:

- **Triangles under budget:** at most the model's effective budget, reported as
  "12,400 of 16,000 (pack budget)". See [Triangle budgets](#triangle-budgets).
- **Scale in metres:** the largest dimension is within the Godot check's plausible
  range. A model whose `acceptance.size` is declared passes, as its builds are held to
  that, so a coin can be 2 cm.
- **Pivot at the base:** the base and the footprint centre are within the Godot
  check's 1 cm of the origin. A model that declares `acceptance.pivot` shows **Pivot as
  declared** and is held to that instead. Bounds come from the vertices, so they match
  Godot's.
- **File name:** the name exports as a clean kebab-case file name, unchanged: only
  Latin letters, digits, single spaces and hyphens, 3–48 characters, not a tool default
  such as `Cube.017`, and no version words such as `v2` or `final`. File names keep only
  a-z and 0-9, so every engine and ZIP tool reads them: 箱 exports as `model.glb`. Planning
  a model says so (`exportsAs`), and `catkit model export NAME --to crate.glb` names one
  model's file.
- **Palette materials:** one material with a base colour texture (a palette atlas), or
  up to 8 materials of flat colours and tiling surfaces such as `catkit_detail_material`'s
  wood grain, one each, beside one textured material such as the atlas or printed eyes.
  Both let placed copies recolour each palette colour on its own. Several atlases or
  painted textures, or more than 8 materials, warn. For a pack that uses only flat
  colours, set `noTextures: true` with `save_style` or `update_pack`. Models with one
  material per colour then pass even above 8 colours. Explicit material limits still
  apply. Set it to false to bring the atlas suggestion back.

Rule results are warnings in **Releases**, shown on the piece; they don't block a
release.

The inspector also renders a turnaround sheet for the selected version: front, side,
back and top orthographic views at one shared scale, with orange guides through the
origin. It is saved beside the GLB as `<revision>.turnaround.png`, rendered once per
version, included in backups, and shipped in releases as `Previews/`.

---
name: asset-review
description: Judge a created or revised CatKit model against its brief, references and automatic checks, and get it reviewed alone or with related models. Use when deciding whether a model is ready or what still needs fixing.
---

# Asset review

Review the artifact that was saved. Tool success confirms an operation completed;
it does not establish visual quality or suitability for a game.

## Inspect the selected revision

Read `pack_context` to identify the selected revision and acceptance constraints.
Create/refine return an exported-GLB image and compact geometry report by default.
Review that image. When multiple sides matter, use `blender_inspect_model` with
`view: "review"` for one contact sheet of perspective, front, side, back, a low
three-quarter view from below and a small-size thumbnail. Read the panel layout and compact geometry in its response.
Request a single view when it answers a specific remaining question or the heaviest
meshes' counts, UVs and materials are needed; `blender_query_model` reads any other mesh. An unchanged view shows nothing new. The Blender
preview has no floor; compare bounds.min[2] with Z=0 when assessing ground contact.

When the pack has a world, a build returns a second picture: the model in the game's scene and light,
at the game's size; `view: "world"` takes it again. Judge there whether the silhouette, the parts that
identify it and any glow read, and fix what doesn't with value, colour or size in the model, not with
more light in the scene. A model that is fine on the grey stage and lost in that picture isn't finished.

Check the work against the actual request:

- Does the silhouette read at the expected viewing distance?
- Are proportions, size, orientation, ground contact and pivot appropriate?
- Does the front view show the asset's front? The glTF front faces +Z (Blender −Y).
  A decorated face, entrance or character face seen from the back view is a defect
  to fix by rotating the geometry, not by reframing the camera.
- Do the exported dimensions, in meters, match the brief's real-world target, including
  depth and thickness? Reporting a measurement is not checking it.
- Is the origin at the bottom centre with the base at Z=0, or at the pivot the brief
  requires and `acceptance.pivot` declares?
- Do separate parts connect without unwanted gaps, intersections or z-fighting?
- Are normals, thin surfaces and intended sharp edges shading correctly?
- Do palette, roughness, transparency and image textures survive GLB export?
- Does the asset share the pack's scale, material vocabulary and detail density?
- Are helper geometry, reference planes or review objects accidentally exported?

Use `read_reference_image` to compare relevant visual references. Separate
observed mismatches from hidden-side choices already recorded as inferred.
Use `arrange_playground` when a lineup is needed for relative scale or cohesion;
do not silently change asset dimensions to compensate for staging choices.

## Faces and moving characters

Check the exported character in the intended light at game resolution and at
conversation distance. Turn it through a full rotation, once at full height and
once close up. Use `blender_inspect_model` with `view: "portrait"` for the front
and both three-quarter views. Compare the actual colour map with the rendered
skin at 2–4× nearest-pixel magnification. Check each variant, even a recolour.

Inspect **forehead, brow, hairline, eyes, nose, mouth, ears and neck seam**
separately. Look for a second brow, mirrored wrinkles, a bright horizontal
stripe, scalp through hair, a gap under a hat or a broken spectacle arm.
Respect deliberate asymmetry, age lines, animal markings and hidden features.
The ready review returns `face` for portraits. A missing checklist or a
`superseded` result needs a current review before relying on the verdict.
Tag an unnamed static character `character` so the reviewer includes its face.

When a flaw recurs, check every user of the shared module, including approved
siblings. Fix the generator or atlas once and rebuild the affected exports.
Recheck the exact files before another handoff. If pixels sparkle or crawl,
render the same angle again with more samples and check the texture and depth
overlap before changing geometry.

## Automatic checks and acceptance criteria

Every create/refine result carries `checks`: CatKit measured the exported GLB for
parts that float (touch nothing that rests on the ground), coincident faces of two
colours that z-fight, closed parts whose faces point inward, glTF validation
errors and the declared criteria. `errors` are defects to fix in the next
revision; `notes` (gaps, an undeclared off-centre pivot or base, zero-area triangles,
validation warnings) are often intended, so judge them. A review runs the
same checks first and returns their errors as a `revise` from "CatKit checks"
within seconds, without renders or the reviewer, so fix errors before asking.

Declare what the brief makes measurable with `acceptance` on `plan_model` or
`edit_model`: `maxMaterials`, `size` (width X, depth Y, height Z
in meters, with a `tolerance` fraction, 0.1 by default), `requiredParts`,
`mustTouch` and `mustNotIntersect` pairs, and `separateParts` for parts meant
to float or stand apart, such as a halo or the separate pieces of a set. Names
are Blender object names; case and ".001" suffixes are ignored, and a trailing
`*` matches a prefix (`["Leg*", "Body"]`: every leg touches the body). Declare
an intended floating part rather than arguing with the check.

The triangle limit is not an acceptance field. Every model has an effective
budget: its own `triangleBudget`, else the pack's, else 25,000 (`pack_context`
shows each model's and the pack's). When the brief states a limit for one model,
set `triangleBudget` on `plan_model` or `edit_model`; `0` clears it. The checks
and the pack rules both measure against it.

When checks pass, the reviewer judges look and fidelity, and a re-review first
says which of its previous findings are fixed (`previous`). It sees
an index of the pack and may open other models and references to compare style,
scale and family consistency; `consulted` lists what it opened. To
make a model match another, name it in the brief or tag it in the request so
the reviewer is pointed at it. Only ready models count as approved examples.

## Review related models together

`review` takes up to twelve models at once, so one reviewer sees them together.
Do that whenever a change touches several models: every model a pack module edit
rebuilt, the colourways of a family, the pieces of a set. Pass a `scope` that
says what changed and where to look, such as "Fixed the mitre slit in the
chess_pieces bishop module; only geometry changed". The scope points the
reviewer to the change. Variants with the same geometry share construction
close-ups. Each character gets its own portrait. A shared defect comes back
once in `family` and in each model's `defects`, so fix it once in the module.

A verdict whose revision, brief, acceptance and latest request have not changed
comes back at once with `carriedOver: true`. Asking again without a new revision
repeats a revise verdict rather than reviewing again; an earlier approval makes
ready instant. A revision that only moves the approved one as a whole, such as a
pivot fix, keeps that approval once the automatic checks pass, with `moved`
giving the offset; any other change is reviewed again.

## Read the technical evidence

Distant views hide construction defects. For any asset with roofs, walls,
floors, canopies or trays, or a character with sleeves, skirts or collars,
inspect with `view: "contacts"` before marking ready. It renders close-ups into
open rims with another part inside (`kind: "opening"`: a hand floating in a
sleeve, hips and thighs that do not meet under a hem, a neck short of its
collar), where parts cross those panels, where a panel stops short
of another and leaves a slit you can see through (`kind: "gap"`, with its width
in meters), where two parts' faces coincide in one plane (`kind: "overlap"`:
z-fighting, rendered as black or speckled patches), and where touching parts of
one palette color change shade at the joint (`kind: "seam"`, the banding of a
ramp restarting per segment). It names
the parts and Blender coordinates in `contactLayout`. Geometry only chooses where to look: judge each panel. A chimney or through-post may be intended; a purlin, post top
or wall poking through a roof, a post through a crate, banding along trim, and
gaps at a junction are defects to repair, not caveats to accept. A report
warning about palette ramps along parts means segmented trim will band.

Create/refine and inspection include Khronos GLB validation. Repair reported
errors before marking ready. Warnings need interpretation; an unavailable or
truncated report is not a clean pass. Format validity does not measure style,
construction, triangle budgets or suitability for the intended engine.

Use `model_complexity` for the same measurements the human sees in the model
inspector. It reports triangles, unique exported vertices, material/image costs,
dimensions and heaviest parts; by default it compares against the actual parent
revision. Use explicit `revisionId` / `compareToRevisionId` to compare versions
without changing the selected model. Measure before and after an optimization.

UV seams and hard normals can increase exported vertices without adding triangles.
Many material primitives and large textures can be expensive even with few
triangles. Primitive counts precede renderer batching and shadow/postprocess
passes; compressed PNG bytes are not GPU memory. Prefer removing invisible or
redundant detail while preserving silhouette, then review the actual pixels.

Compare triangle counts, dimensions and material/image counts with the brief when
the tool reports them. Explain significant budget overruns. Do not invent a
universal triangle limit, texture size or file-size cap for every platform.

For texture problems, use `blender-uv-texturing`; for surface appearance use
`blender-materials`; for silhouette or structural defects use `blender-modeling`.
Repair the defects, highest impact first, and judge the new preview.
Stop when the request is satisfied or a concrete capability/reference limit
prevents further progress. Avoid unbounded polishing without observable benefit.
Running out of revisions is a reason to stop, not a pass: keep the model in
progress and name what still misses the brief.

A render and summary statistics do not validate every mesh property. Do not claim
UV integrity, manifold geometry, rig quality, collision behavior, LOD transitions
or engine compatibility unless those properties were actually checked. CatKit's
GLB review is useful delivery evidence; an intended engine still needs its own
import and runtime checks when those are part of acceptance.

## Report and preserve status

Create/refine tools save new in-progress revisions. Keep that status until review
supports the user's requested completion criteria; creating a file alone must
not automatically mark the model ready. Call
`review`, which makes it ready, only after the relevant checks pass and
`checks.errors` is empty. If inspection fails, say the revision
exists but visual verification is blocked and retain in-progress status.

Report the concrete result, the visual/technical checks performed and any
remaining limitation. Distinguish a generated Blender model from an imported
sample, and a visually reviewed GLB from an engine-validated production asset.
Mention reference inference or export approximations when they affect use.

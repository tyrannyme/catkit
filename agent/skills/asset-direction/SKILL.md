---
name: asset-direction
description: Turn a theme into a coherent CatKit pack direction and model briefs. Use when starting or extending a pack or a family of assets, or when visual direction is unresolved.
---

# Asset direction

Make the pack's visual decisions concrete enough to build and compare. Scale the
brief to the request; a small prop does not need a production questionnaire.

## Ground the direction

- Read `pack_context` before editing. Reuse the pack's style, model briefs and
  existing visual language unless the user asks to change them.
- Use `read_reference_image` for the pack and model references that affect this
  task. A filename, note or reference ID is not visual evidence.
- When matching an existing or bundled model family, visually inspect a
  representative model before recording shared direction or authoring new geometry.
  Use `blender_inspect_model` for a stored model or `playground_context` for a
  staged reference. A provider name such as Kenney is not visual evidence.
- Distinguish references for style from references for shape. A painting can
  establish palette without specifying the prop's dimensions or hidden side.
- Resolve named item tags against the actual pack. Keep model-specific decisions
  in that model's brief instead of silently changing the whole pack.

## Record buildable constraints

Shared decisions go in the pack's style, and each asset's purpose and
distinguishing features in its brief. `plan_models` adds a whole asset list in one
call, `edit_model` changes one, and `edit_models` moves or tags many at once. Preserve
existing notes when adding constraints. Useful decisions include:

- Shape language, silhouette, proportion exaggeration and detail density.
- Palette roles and material finish, with a few stable cues across the family.
- Shared physical scale, ground contact and attachment or rotation pivots.
- Expected viewing distance and features that must remain readable there.
- Target runtime, triangle and texture budgets when known; otherwise record
  provisional choices instead of presenting them as platform requirements.
- For a multi-part asset, a construction plan: which identifying features are
  modeled and which are painted, triangles per part and materials. The blockout
  review checks the plan against the references before detailing.

Ask only when a missing choice materially changes the result. For a routine
static prop, CatKit's GLB playground is a useful initial review target. Keep
rigging, animation, collision and LOD work outside the brief unless needed.

## Choose the palette

Colours the person asked for, and those in the pack's style, palettes and
references, are the palette; build on them. So are the colours a subject can't be
without. Otherwise settle them before the first model, from the pack's
`colourStarts`: three sets drawn for this pack, which `pack_context` shows until
the pack has a look, as `create_pack` does.

1. For each set, picture the pack's subject where those colours would be true:
   the place, the hour and the weather, what things are made and painted with.
2. Build on the set that gives the most particular picture and suits the mood
   the game wants. Keep its main hue, its strength and how dark or pale it is;
   move single colours as far as real materials there need.
3. Give each colour a role: the large areas, the secondary materials, and the
   accent for what players must notice. The backdrop is for scenes: use it for
   their sky and ground.
4. Write the colours and their roles in the pack's style, with a sentence on why
   they belong to this subject.

Save them with `project_palette` when models share them.

## Establish the family

For an unresolved cast, look at comparable games in play. Record what makes a
face readable at the player's distance, how the lighting changes skin and fabric,
and which details come from paint or silhouette. Distinguish observations from
published budgets. Keep the artwork original.

Settle the look on one representative character. When taste is still open,
show a few genuinely different treatments of that same person under the same
light, camera and runtime budget. Get the user's reaction before multiplying
that choice across the cast. Then vary age, build, posture, face, clothes and
props when casting each role. Record the chosen direction and later corrections
in the relevant brief or shared style. If the look is already settled, use it.

Start with a representative asset when the request spans a new family. Review
its silhouette and materials before repeating those decisions across the pack.
Vary features that identify each asset while keeping scale and surface treatment
consistent. Once the representative works, move its construction into a pack
module (`pack_module`) with parameters for what varies, and build the rest of the
family as few-line scripts that import it, so a shared fix is one module edit. Use `arrange_playground` for a lineup that exposes differences in size
and detail, rather than hiding them with individually flattering camera framing.

For an immersive environment family, plan the pieces that make a place feel
inhabited, not just a hero prop and effects: a clear architectural or character
focal point, paths or ground details that lead toward it, foliage in varied
silhouettes, and a few foreground and distant forms. Brief these as real models
when the pack lacks them. Define a shape language that survives scene scale:
strong large forms, asymmetric secondary shapes, and small detail only where
the camera can read it. In a stylized fantasy scene, material roles such as
cloth, timber, stone, leaves, metal and glowing glass
should remain distinct under the target lighting. Judge the family in a staged
eye-level view as well as in isolated model previews. Postprocessing cannot
replace missing forms, weak silhouettes or unfinished surfaces.
If the reference relies on painted light, grain, cloth variation or color
breakup, choose one representative surface and verify its look in the exported
GLB early. Use `blender-uv-texturing` for portable image maps or baked detail
when the surface calls for it; use simple materials when they already meet the
brief. Extra geometry strokes alone rarely reproduce broad painted shading.

If a concept image would resolve the direction and the pack has no reference
models or images that already define it, use `generate_reference_image`; don't
ask first, since its approval card is the question. It draws with the image
model the user chose. Attach `referenceIds` for stored
images, `capturePaths` for saved playground compositions, or `modelImages` to
render selected assets automatically. Prefer an existing saved capture for scene style
and `modelImages` for asset closeups, attached together in one generation call.
Change the live camera or save another capture only when a custom playground
view is needed. Show representative existing assets when matching a family, and
identify style versus shape references in the prompt. The tool
handles paid approval and returns the generated image for review. Save a model
concept to that model using `modelId`. Generated concept art remains a reference,
not a generated 3D revision; it can be the input to a Tripo generation.

## Handoff

Use `reference-to-model` for image-led reconstruction and `blender-modeling` for
geometry work, or `tripo-3d` when an organic or complex subject (or a quick match of
a concept image) is better generated than built; a Tripo GLB is a starting point
to fix and review. Finish with `asset-review` after a GLB exists. Samples are
existing fixtures, and Meshy is not connected. Describe the actual
artifact created and the remaining uncertainty without labeling a brief or
concept image as a finished model.

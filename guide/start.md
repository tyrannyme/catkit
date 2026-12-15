# Working with CatKit

CatKit keeps packs of 3D models for games. You write Blender Python; CatKit runs it in a
background Blender, saves every build as a version with its script, `.blend` and GLB, checks it,
and shows you a render. Nothing here needs an account, a key or a window.

Packs, models, palettes and scenes go by name, `folder/name` or ID. You never make an ID up: what
is new gets one.

## The loop

1. `create_pack`, or `list_packs` and `pack_context` for one that exists. Read its style,
   palettes and references before you build, and look at the reference images. Colours they or the
   user set are the pack's. Otherwise create the pack with its name alone: the answer's
   `colourStarts` are three sets of colours drawn for this pack. For each set, pick a place, a time
   of day and a season where the subject would have those colours. Build on the set whose scene is
   the most specific to this subject, and write in the style with `update_pack` what each colour is
   for and why it belongs there.
2. `plan_models`: a brief for each model, with its real size in metres, its parts and what makes
   it recognisable. Put what can be measured in `acceptance`, such as
   `size: { width, depth, height }`, and the triangle limit in `triangleBudget` (25,000 unless the
   pack says otherwise).
3. `blender_create_model` builds one model, and `build_models` as many as you like in one call.
   Anything two models share goes in a `pack_module` first, so each script stays a few lines. Keep
   scripts in files where you can: `code: "@/path/to/crate.py"` reads one.
   Read `guide { topic: "blender" }` before your first script; `guide { topic: "helpers" }` lists
   what a script can call. Pieces that snap together, and ground made of tiles, have
   rules of their own: `guide { topic: "kits" }`. So do models for phones or crowds, and things a
   few centimetres long: `guide { topic: "light" }`.
4. Look at the render and the `checks` that come back. An error in `checks` must be fixed; a
   note may be intended. Change a model with `blender_refine_model` and `edits`, exact replacements
   in its saved script, rather than sending the whole script again.
5. See the models together early, not at the end: `arrange_playground` places them in the pack's
   scene and `capture_playground` takes its picture. Sizes, colours and styles that don't match
   show there first. `guide { topic: "releases" }` has an example. When you know the game's camera
   and picture size, make them the pack's world, and every build from then on also comes back as
   the game shows it: `guide { topic: "blender" }` says how, under "The pack's world".
6. Have the finished models reviewed: call `review`, judge them as `guide { topic: "review" }` says, and
   give your verdicts with `submit_review`. Only this makes a model ready.
7. `prepare_release` lists what still blocks a release, each with what fixes it. `build_release`
   writes the store ZIP, and `export_models` single files.

For portable particles, trails and smoke, read `guide { topic: "effects" }`.

## Rules

- What the user asked for comes before any advice here or in a skill.
- A picture is the only proof. Don't say a model is right before you looked at its render.
- A failed build saves nothing. Read the error, change the script, build again.
- Nothing is lost by changing a model: earlier versions stay, and
  `edit_model { modelId, selectedRevisionId }` goes back to one.
- Long work is a job with an ID, and runs on whether or not anyone waits for it: don't start it
  twice. `get_job` waits for its result.
- Errors have a `code`, a `message` and often `next`, the thing to do about it.
- Some work costs the user money: `generate_reference_image`, `generate_3d_model` and
  `process_3d_model`. Use them only when the user asks for it. They approve each request.
  Approvals and settings are theirs: never run `catkit approve` or `catkit settings set`
  unless they tell you to.
- `save_pack_note` keeps what the next agent should know about a pack, such as a technique that
  worked. Read the notes there are with `pack_notes`.
- Others may work in the same library. `guide { topic: "together" }` says how to stay out of
  each other's way.

Load the skill that fits the look or the kind of model before you build: they hold most of what
makes the result good. `find_tools` searches everything there is: operations, helpers, pages and
skills.

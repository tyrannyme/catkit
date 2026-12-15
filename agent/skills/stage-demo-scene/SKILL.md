---
name: stage-demo-scene
description: Arrange CatKit models, compose the playground camera, and save reviewed captures from the actual Three.js renderer. Use for asset lineups, product shots, scene presentation, screenshots, and clips or GIFs of a scene. For a landscape with atmospheric effects, also load scene-environment.
---

# Stage a demo scene

Build a composition that demonstrates the requested assets and their use. Choose
a clear focal point and supporting arrangement from the request and pack style.
Keep a flat product shot when the request calls for asset clarity. For an
environment hero with terrain, weather, atmospheric lighting or effects, also
load `scene-environment`; its recipe is deliberately separate from this core
staging workflow.

## See the starting scene

Read `pack_context`, resolve the intended scene and models, then call
`playground_context`. Look at its actual Three.js image and read the camera,
viewport size, instance IDs and loaded world bounds. Stored transforms alone do
not reveal occlusion, material appearance or the apparent size of an asset.
Pass that scene's `sceneId` to later playground tools; omitting it selects the
first scene, which may be different from the user's current scene.

For several distinct previews, use `manage_playground_scene` with `create` for
an empty scene or `duplicate` to branch an existing composition; `rename` gives
it a useful label. It returns the scene's ID. Give each scene a clear
purpose, such as a clean product view and an environment hero, and pass its ID
to every arrangement, camera, grounding and capture call. Preserve each scene's
composition while working on another.

If the viewport can't start or an asset doesn't load, report the actual limitation. A Blender
render is not evidence that this playground scene loaded or looks correct.

## Arrange using live bounds

Use `arrange_playground` to add models, update or duplicate existing instances,
remove unwanted instances and choose background, ground and lighting. Preserve
existing composition outside the requested change. Reuse returned instance IDs;
a model ID identifies the source asset, not a particular placed instance.

To show one model several times in different colours (a team of pawns, a row of
stalls), place copies and give each its own `colors`; never build model variants
just for a scene. `playground_context` `modelColors` lists the slots of each model it lists objects for
(in a big scene, ask for them with `objectQuery`): its
palette colours (`Body`, `Trim`) or its material names. Change the slot that
carries the identity, such as a body, and leave faces and details alone. To match
another palette's colourway, pass that entry's `color`, `shadow` and `highlight`.
Check the result in the returned image.

For repeats of one model (a fence line, crop rows, a lineup, chairs round a
table), use an `arrays` entry instead of typing each position: `shape` row, grid
or circle with `count` and `spacing` or `radius`, from a `modelId` at a centre
`position`, or extending from existing `objectIds` as one set (a table with its
chairs). Add a little seeded `jitter` for natural rows such as crops or rubble,
and `group` to name the set. To line
up or space objects that are already placed, use `align` (low side, centre or
high side of their bounds on one axis; `y` `min` levels their bottoms) and
`distribute` (even gaps, or an exact `gap`), rather than computing positions.

Group the pieces that belong together, such as a table with its chairs, a market
stall with its crates or one chess side, with an `arrange_playground` `groups`
entry: `objectIds` and a short `name` make a group, `groupId` changes one. The user
sees each group as one named row in the Objects list, and clicking it selects
the set. Move, turn (`rotate`, radians, about the members' centre), `scale` or
hide a whole group with one entry instead of updating each member; its spacing
turns and scales with it. `playground_context` shows `scene.groups` and each
object's `groupId`. Groups are one level deep, and objects added in the same
call have no IDs yet, so group them in the next call (an array's `group` is the
exception). Ground the members again
after turning or scaling a group on uneven terrain.

Use `environment` overrides for backdrop/ground colors, sun direction and strength,
ambient fill and exposure. A simple bounded `terrain` base can help a diorama;
`frameAll` includes the base, while `frameObjectIds` fits only the selected
instances. Overrides merge; `environment: null` resets them. A background preset
clears custom backdrop/ground colors, a lighting preset clears custom light
overrides, and explicit overrides in the same batch win. For metal, glass or gloss
that needs real reflections, `environment.hdri` lights the scene with one of the
pack's HDRIs; `scene-environment` covers when to choose one over a generated mood.

Playground coordinates are **Y-up**, with XYZ Euler rotations in **radians**.
Instance scale multiplies native GLB dimensions; positions use the original
asset origin. Do not copy Blender Z-up positions directly or assume all models
are normalized to the same size. Use actual loaded bounds for spacing and ground
contact. After adding or transforming floor-standing objects or changing terrain,
call `ground_playground` with those scene instance IDs. Omit `objectIds` only when
every object should rest on solid terrain or floor. Exclude intentionally
floating, stacked or waterborne objects. Grounding saves Y positions and returns
a fresh image and bounds; inspect that image before further changes.

Use a purposeful arrangement: a readable family lineup, a small environment
showing how pieces fit, or a hero with supporting props. A product shot generally
needs even fill, restrained effects and a clear silhouette. For an immersive
hero, compose a place around the model: a few foreground forms at the frame
edges, a readable hero and its supporting activity in the middle, and quieter
distant silhouettes. Let a path or prop rhythm lead the eye toward the hero.
Vary height and spacing rather than making a straight row of equal-size copies.
Keep signs, faces and defining features visible. Effects can enrich a scene
that already reads; they cannot disguise missing scenery or boxy geometry.

For a clean product shot, start with `ground: "plain"`, `lighting: "studio"`
and an `environment` whose sky colours come from the pack's style, in a value the
hero stands out from, and ground the hero. Space supporting instances
from their loaded bounds, leaving a visible gap around each silhouette. Start
with `set_playground_camera` using `projection: "perspective"`, `fov: 35`,
`view: "front"` and `frameObjectIds` for the intended instances. Inspect the
returned image; when depth is important, move the camera toward a three-quarter
view using an explicit `position` and the reported target in a separate call.
For orthographic catalog art, use `projection: "orthographic"` with the same
bounds-based framing and inspect actual apparent scale before capture.

For an immersive hero, use a perspective camera near the subject's eye or
working height, aimed at its important face or activity. Start with
`fov: 35` and `frameObjectIds` for the hero and its immediate companions, then
move to a three-quarter position using their bounds and the reported camera
target. Judge the path, foreground and distant layers through that camera;
`frameAll` may give empty edges or make the subject too small. Once the hero is
clear, pass its scene instance ID as `focusObjectId` to `set_playground_camera`
to focus depth of field from loaded bounds. It enables depth of field and
returns the focused preview. Keep it off for catalog views or when the whole
asset family must remain sharp. If focus blurs the hero or useful context,
reduce `aperture` or `maxBlur` with `arrange_playground` and inspect again.

After an arrangement, look at what changed: call `set_playground_camera` when
framing needs to change, `ground_playground` when objects need ground contact,
otherwise `playground_context`. These return a live image and bounds; avoid an
extra inspection when the returned image already answers the question.

Before polishing a requested environment, check the composition against its
concrete nouns. A roadside scene needs a visible route; a line of grass clumps
is not a road. Establish foreground, subject and quieter background masses while
the frame is still simple. Use existing assets or author the missing path/dressing
within scope. Inspect those relationships before multiplying props or enabling
effects. Repeated props should form varied clusters, not an evenly spaced border.

A final check must compare requested and visible attributes: is a blue sky visibly
blue, is the focal object readable, does the route lead somewhere, are the depth
layers present? Do not describe a setting from its numeric configuration when the
saved pixels disagree. Report missing features honestly and repair them while
work is actionable. Avoid rereading a capture that was just returned unchanged.

## Compose the camera and review

Use `set_playground_camera` to aim at a useful target and choose perspective or
orthographic projection. `frameAll` or `frameObjectIds` fits actual bounds;
framing IDs are scene instance IDs. Use one framing choice per call. Standard
views can establish an angle; explicit position is a separate operation from
standard views or automatic framing. Perspective `fov` is vertical degrees;
orthographic `viewHeight` is world-space height.

Review the image returned by `set_playground_camera` directly; it shows the
resulting camera, so a separate `playground_context` call is unnecessary unless
the scene changes. Read the image for clipped extremities, weak silhouettes,
distracting tangencies, unwanted occlusion, floating objects and useful negative
space. Name the largest visible defect, change the one or two controls that
address it, then inspect fresh pixels. A successful mutation or bounds report
does not establish a successful composition.

A view to come back to is a shot: `set_playground_camera` with `shot: { name, width, height }`
saves the camera and its picture size under a name, and leaves the scene's own camera alone. Save
one for each picture a store page needs, or for the game's own camera and resolution, and retake
it with `capture_playground` `shot` whenever the scene or its models change. With `shot.worldAt`
the shot also becomes the pack's world, in which every build is then shown.

## Film a shot

For a clip, video or GIF give the shot a `film`: what moves lives there, so leave the scene and its
own camera alone. An example, of which only `seconds` is needed:

`film: { seconds: 4, fps: 30, loop: true, orbit: 360, objects: [{ objectId: "<id>", clip: "fly", path: [[-9, 3, 0], [9, 3, 0]], turn: true }] }`

- `seconds` is at most 30, `fps` 10, 20, 30 (the default) or 60, and a GIF is drawn at 20 at most.
- The camera moves by `orbit`, degrees around its target, or by `cameraKeys`,
  `[{ at: <seconds>, position, target, fov }]`. In a loop an orbit that isn't whole turns swings out
  and back.
- An entry of `objects` plays a `clip` of one `objectId`, or of every copy of a `modelId`. An object
  can also follow a `path` of Y-up points at an even speed, on a smooth curve; `closed` joins its
  ends and `turn` points the model's front along it. Pieces attached to it come along.
- The scene's effects play by themselves. They join in a loop when the film takes a whole number of
  their loops, and fade into the start otherwise: `seam.fades` then, and a note names a better length.

The eight frames that come back are the film: check in them that the subject fills a good part of
every frame, stays inside it and faces the way it moves. For `loop: true` everything must end as it
started: a path that is `closed`, or that begins and ends out of the picture, whole turns of
`orbit`. `seam.changed` is the share of the picture that jumps there, effects included, and
`seam.cause` names what does. Fix that and set the film again, then save it once with
`capture_playground` `shot` and `format`, and link the file by its `film.path`. Film a GIF at
half the size of a WebM.

## Save and inspect the deliverable

Use transient inspections while composing. Once the scene is ready, call
`capture_playground` at the intended dimensions to save a clean PNG in the pack.
Look at the returned saved image; a different output aspect ratio can change
cropping even when the live preview looked good. Fix an observed defect and
capture again when necessary, without filling the gallery with speculative takes.

Use `read_capture` with the exact saved path when revisiting a capture. Report the
scene and saved capture that were actually inspected, with any remaining visual
limitation. Captures are associated with their scene. In the final reply, give
each preview a natural Markdown link using the exact relative path returned by
`capture_playground`, such as `[Forest hero](captures/example.png)`. Never claim
the deliverable looks right from script success alone.

## Fit pieces at named spots

Read `modelSpots` in the `playground_context` result. In `arrange_playground`, give a new piece
`attach: {to: objectId, spot: "socket_lamp"}` instead of position. Add `with` for
the new piece's mating spot. For every copy, use one array
`{shape:"spots", modelId:lampId, onto:postModelId, spot:"socket_lamp*"}`.
A `chain` array repeats a `run` of modelId and count pairs, joining `spot` to
`with` from the first position. Read `fit` for gaps and missing spots.
Use `reseat:true` after rebuilding the mounts.

## Ground maps

Use one `arrange_playground` array for a text map, for example
`{shape:"map",position:[0,0,0],legend:{g:grassModelId,b:bankModelId},rows:["g g b1 .","g b b1 ."]}`.
Position is the first cell centre. Rows go +Z and columns +X. Append 1, 2 or 3
for positive Y quarter turns. A dot skips a cell. Use tiles with the same square
grid and named edges. Read `fit` for wrong turns by row and column. A following
`spots` array can fill the wall mounts. The scene's floor hides ground below level 0:
start the map as high as its deepest tile goes down, and raise the water with it.

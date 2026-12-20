# Scenes and the playground

## Scene evidence

`playground_context` lets the agent see the actual
Three.js viewport and read loaded object bounds. A scene of more than 80 objects
comes back as counts and bounds per model and group (`objectsByModel`, `groups`);
`objectQuery` (part of a model or group name) or `objectIds` lists those objects'
transforms, bounds and colour slots, up to 150: a 494-object scene read whole is about
70K tokens. `arrange_playground` applies
batched additions, duplicates, transforms, per-copy colours and environment changes,
and `clear: true` empties the scene first;
`set_playground_camera` aims or frames the camera and saves its target, projection,
and lens settings. `capture_playground` waits for models and transitions, renders
at the requested resolution without editing helpers, and saves a PNG to the pack.
Camera changes, inspection, and capture return image pixels to the agent; `read_capture`
reopens a saved image. Inspection images do not fill the capture gallery.
The studio draws these pictures while it is open, over an authenticated loopback bridge on
a free port saved in the data folder's `ports.json`. For the `catkit` command and MCP
clients a [headless browser](headless-renderer.md) draws them when it is closed. Blender
isn't involved either way.

`arrange_playground` also controls terrain, water, sky and lighting, depth of
field, bloom, color grading and particles. Terrain can be flat or shaped;
`ground_playground` places standing objects on its surface. Environment overrides
merge; `environment: null` resets them and `terrain: null` removes the base.
`ground: "none"` leaves out the endless floor, for a scene in the air or in space.
Choosing a backdrop or lighting preset clears the corresponding overrides.
Presets are starting points: the saved capture is the evidence for composition,
color, depth and atmosphere.

## Shots and the pack's world

A shot is a named camera of a scene with the size of its picture, for a view worth coming back to:
the one a store page shows, or the one the game has. The camera menu at the bottom right of the
viewport lists the scene's shots. **Save view as shot…** saves the view as it is, and each shot can be
looked through, moved to the current view or removed. Agents save them with `set_playground_camera`
`shot`, which leaves the scene's own camera and your view alone, and take their picture with
`capture_playground` `shot`. Shots are drawn without the editing grid and without depth of field,
whose distance is set for the scene's own camera. A release's scene JSON lists them.

One shot can be the pack's world (**Use as the pack's world**, or `worldAt` in the same call). Every
build by the agent is then drawn twice: on the grey stage, and in that scene through that camera at
exactly its size, with the model's width and height in pixels. A model that looks fine close up can
vanish at night or at 30 pixels, and this is where it shows. If the scene holds copies of the model,
the largest in the picture is measured; if not, one stands at the world's point for the picture and
is never saved. Notes say when the model is under 16 pixels, cut off by the edge or out of the shot.
They fail nothing.

The second picture is drawn while Blender renders the first, so it rarely adds to a build's time. The
first one after the engine starts has to load the scene and takes a few seconds. If it can't be drawn
the build is saved all the same and `worldError` says why. `update_pack { world }` picks another shot
or, with `null`, none. Removing the shot does the same.

## Filming a shot

A shot can have a film: up to 30 seconds in which the camera and the objects you name move, saved as
WebM or GIF at up to 1920 × 1080 for a store page or a post. The motion belongs to the shot, so the
scene itself stays still. Agents describe it with `set_playground_camera` `shot.film`:

- The camera circles its target with `orbit`, in degrees, or moves through `cameraKeys`.
- An entry of `objects` plays one of a model's clips, moves one object along a `path`, or both.
  `turn` points its front along the path, and `closed` joins the path's ends. Pieces attached to what
  moves follow their spot.
- `loop` makes the end run into the start. Clips then play a little faster or slower so that whole
  cycles fit, and a note names a better length when that is more than a tenth. An orbit that isn't a
  whole turn swings out and back. The last half second of any particles fades into the half second
  before the start.

[Effects](effects.md) in the scene play in the film too. Looping ones are in full swing from the first
frame, and one that plays once starts with the film, once in each pass of a loop. An effect on a spot
of something that moves gets its place and speed on the way, so a trail follows the path's curve. A
loop's effects join at the seam by themselves when the film takes a whole number of their loops: for
effects that loop every 1.5 and 2 seconds, a film of 6 or 12 seconds. Otherwise their last half second
fades into the start like the particles', and a note names a length that needs no fade. Films of the
same scene and shot have the same frames each time.

Agents can't watch video, so they get eight frames on one sheet. They also get `seam`: the share of
pixels that change where a loop starts again, and what jumps, such as a path that stays open. It
counts the effects too, and says `fades` when they or the particles fade into the start instead of
getting there by themselves. An edge that only shimmers by a pixel doesn't count, nor does an object
that jumps out of sight.

`capture_playground` with the shot and `format: "webm"` or `"gif"` films it into the pack's `films/`
folder, always out of sight, and a conversation's link to the file shows it in its folder. A GIF has at
most 20 frames a second and 255 colours, and is several times larger than a WebM: film it at half the
size. In the camera menu the shot shows its seconds, and **Play its film** plays it in the viewport on
the timeline that clips have, with the scene's effects as they will be in the film. Only ambient
particles keep their own time there, and a fade into the start shows once it is exported.
**Export WebM** there saves it where you choose, and turning the camera pauses it so you can look
around.

On a GPU a 4-second film at 1280 × 720 takes about 3 seconds, and about 4 in a scene of 500 objects.
Without one, each frame takes seconds.

## Annotating a view

**Annotate** freezes the Playground or Model view so you can mark what to change:
rectangles (R), circles (C), arrows (A) and text notes (T), in red, yellow, blue
or white. Hold Shift for a square or a round circle. After drawing a box, circle or
arrow, a comment box asks what should change there; Enter saves the message as a
tag beside the mark, and Skip, Escape or a click elsewhere leaves it without one.
Ctrl Z removes the last mark; the X discards the annotation and returns to the live
view. The next chat message attaches the marked-up view, and can be sent without
text.

The image is saved in the pack's `annotations/` folder, linked in the message and
kept out of the Captures tray; backups include it. The agent also receives each
mark's position, its message and, for boxes, circles and arrows, the scene instances or model
parts under it, found by ray casting while the view is unchanged. A scene
annotation also carries its camera so the agent can return to that viewpoint.

## Viewport controls

- The inspector folds to an icon rail at the left edge. **[** or the rail's toggle opens and folds it; the rail's tabs choose Playground, Model or Pack, and choosing the open view again folds it. It remembers its state and starts folded below 1440px wide windows.
- Orbit with middle-mouse drag; pan with Shift–middle-mouse or right-mouse drag. Scroll or Ctrl–middle-mouse drag to zoom.
- Left-click a scene object to select it; **Ctrl** or **Shift**-click adds an object to the selection or takes it away, and **Esc** clears it. Use the toolbar or **G**, **R**, **S** to choose the move, rotate, or proportional-scale gizmo, then drag a handle. Several selected objects share one gizmo at their centre and move, turn and scale as one piece. **Esc** or right-click cancels an active transform. Edits save on release.
- Clicking an object in a group selects the whole group; clicking it again selects that object alone.
- Toggle world/local axes in the toolbar. Hold **Ctrl** or enable the magnet to snap moves to 0.25 units, rotations to 15°, and scale to 0.1 steps.
- Drag a model from the tray to see a translucent placement preview. Its base rests on the ground or the object under the pointer. Release to place and select it; hold **Ctrl** to snap placement. Leaving the viewport or cancelling the drag clears the preview.
- **F**, **Numpad .**, or double-click frames the selection; **Home** frames everything. **Numpad 1 / 3 / 7** select front/right/top views; hold **Ctrl** for the opposite view. **Numpad 5** toggles perspective/orthographic. The view toolbar provides the same actions without a numpad. CatKit uses Y-up coordinates.
- **Delete** removes the selected objects. **Ctrl Z / Ctrl Shift Z** undo/redo scene edits in the current session, including placement and inspector changes. The agent's edits are undo steps too, one per turn of the conversation, named after its tools (Edit ▸ _Undo Agent: arrange playground ×3_), so Ctrl Z after the agent changes a scene brings back the scene from before that turn; undoing one of them says so in a toast. Claude Code's tool calls are one step each. Renaming a scene is a step too. Each scene keeps its own history, so an edit to a scene you aren't looking at is still undoable when you open it. A new agent edit clears redo instead of being overwritten by it; one that lands while you drag leaves the dragged objects where you put them and becomes its own step before yours, and your release is made again on top of it if it saved first. Every undo checks the saved scene first, so it never overwrites a change it hasn't seen; a step the store refuses (a model or HDRI it used was removed) clears that side's history, undo or redo, keeps the other, and says why.

Viewport shortcuts are scoped to the viewport so typing in chat and inspector fields stays independent. Model view supports navigation; scene gizmos are available in the playground. Captures omit selection boxes, gizmos, and placement previews.

## Parts of a kit

One `arrange_playground` call can place any number of different parts within the usual
1,000-object limit. Give each addition a `part`, the exact name of a static GLB node.
The node and its children move together. Position places its own pivot, leaving out
the offset that spaces the pieces apart in the model. For example, use these additions
with `catkit scene arrange Yard --pack Market --additions @signs.json`.

```json
[
  { "modelId": "Signs", "part": "East", "position": [1, 0, 0] },
  { "modelId": "Signs", "part": "West", "position": [-1, 0, 0], "rotation": [0, 3.141593, 0] }
]
```

Use `attach` in place of a position to snap to a named spot. A `spots` array with
`part: "Flag"` fills the matching mounts with just that piece. A row, grid or circle
can repeat one part, or show them all with `part: "*"` and no count. For example,
`{"shape":"grid","modelId":"Signs","part":"*","position":[0,0,0],"spacing":2}`
uses `acceptance.separateParts` in order, falling back to the named mesh nodes.
Large batches return a count and the first eight pieces. Use `playground_context`
with `objectQuery` to find objects by part, model or group name.

## Named spots

Selecting a piece shows its spots as blue dots. With the magnet on or Ctrl held,
drag its origin or a free spot within 30 cm of another piece's free spot to snap.
The inspector names the mount. Move the parent to carry the assembly. Move a child
alone to detach it. Copying a set keeps links inside the copy. Grounding the whole
scene places the roots and carries their attached pieces.

The [kit guide](../guide/kits.md#assemble-the-kit) shows how to join pieces and fill
mounts in bulk. Objects keep their world transforms alongside the attachment, so a
rebuild leaves the scene in place for inspection. The scene tools report missing
spots and joints off by more than 2 mm or 0.5°. They also look for nearly facing
open ends of the same kind within 25 cm, including a ring's final joint. The first
12 findings and the total count come back. Use `reseat` to fit the assembly again.

## Ground maps

A [map array](../guide/kits.md#ground-tiles) lays down ordinary objects on a
square grid. The scene checks adjoining edges in their actual orientation,
including their heights. A mismatch names both tiles by row and column, counted
from one at the minimum X and Z of the visible tiles of that size. Maps at different
heights are checked together. Ground lower than the scene's floor or terrain is reported
too, with how far to raise it, because neither the window nor a capture shows it.

A prop with a horizontal face flush with the visible floor, flat terrain or a tile
top can flicker. The fit check suggests raising it by 1 cm. Faces must overlap
over an area. A shared edge or a single point of contact is fine. Hidden objects
stay out of this check. Each prop counts once towards the same 12 displayed findings.

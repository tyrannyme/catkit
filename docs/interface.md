# The interface

## Managing and iterating

The app bar holds CatKit's menus (**Pack**, **Edit**, **View**, **Window**, **Help**,
each listing its shortcuts), the pack switcher, the pack's readiness and its
connections. The pack switcher shows the open pack's cover, its latest capture
unless a capture was chosen with **Use as pack cover**, and opens a menu of recent
packs with their covers and readiness, **All packs…** (Ctrl O), **New pack…**
(Ctrl N), **Back up…** and **Restore from backup…**. The readiness meter (`32 of 101
ready`) shows the ready models in the tray when clicked. Connections are status
lights with names (Eve, Blender, Codex and each saved key), folding to one light
below 1360px. **View** switches between the dark and light themes. The status bar
along the bottom names the open scene or model, its object or version count, the
selection, and when the pack was last saved.

**Ctrl K** opens command search: type to find any action (frame, capture, undo,
new model, check pack, theme…), model, scene, pack or settings page, then Enter runs
it; each result shows its shortcut, and models show their thumbnails. A group lists
six results, then a **+N more** row that opens the rest of that group in place.
**F6** and **Shift F6** move keyboard focus between the app bar, inspector, viewport,
Assets and chat, with a blue ring on the focused panel. Every shortcut is listed under **Help ▸ Keyboard shortcuts**. While
a dialog is open the studio's shortcuts (Ctrl Z, Ctrl G, `[`, Ctrl N, Ctrl O) wait,
so they never act on the scene behind it; Ctrl K and Ctrl , still work.

The **Scene**, **Model** and **Pack** tabs on the tool rail choose what the
viewport shows and what the panel edits; selecting a model in the tray opens the
Model tab, and dragging one into the viewport returns to the Scene tab. The
inspector is one panel with tabs rather than one long scroll: **Scene**,
**Lighting** and **World** for a scene (the scene picker with its **…** menu for
duplicate, rename and delete, the objects, and the selection's position, rotation
and scale as X, Y, Z fields whose letters scrub the value when dragged); **Model**,
**Brief** and **Details** for a model (rename and delete in its **…** menu); and
**Style**, **Palettes** and **References** for the pack. Sections are accordions
that remember whether they are open, and each view remembers its tab. The
tray's **Add** menu creates a named model, imports a GLB or FBX, or adds a sample
model. **Capture** and **Annotate** float over the viewport; the size beside
Capture picks the resolution, and a saved capture's toast has **Show**, which opens
the Captures tab. The axis gizmo under them looks down an axis when one of its ends
is clicked. The camera menu at the bottom right switches perspective and
orthographic, picks the front, right or top view (Ctrl+click for the opposite side)
and frames the selection or everything. It also lists the scene's
[shots](scenes-and-playground.md#shots-and-the-packs-world) and saves the view as one; a shot with a
[film](scenes-and-playground.md#filming-a-shot) plays it. Selecting an object in a scene shows its
task bar over the viewport: **Open model**, duplicate, hide, group or ungroup,
frame, **Ask agent** (mentions the model in the composer without sending) and, in
its menu, focus the camera or remove it from the scene. With several objects
selected the bar names the group or the count, and its actions apply to all of
them.

### Selection and groups

The Objects list selects like the Assets panel: click selects, **Ctrl**-click
toggles an object and **Shift**-click selects the run from the last one clicked;
**Esc** clears. **Ctrl G** (or Edit ▸ Group objects) groups the selection and
**Ctrl Shift G** takes it out of its groups. A group is a named row at the top of
the Objects list that folds open; clicking it selects its members, double-click or
**F2** renames it, and its eye hides or shows them all; showing a group shows every
member, including one hidden on its own before. Groups are one level deep.
Duplicating a whole group makes a new group of the copies (_Stall copy_); copying
some of its members adds them to the same group. With several objects selected the
inspector shows their centre, which moves them together, and the rotation and
scale they share, with a dash where they differ; an edit there sets that value on
each of them. Every one of these edits is one undo step.

With several objects selected, Edit ▸ **Align and distribute**, command search and the
task bar's align menu line them up by their models' bounds: left, centre or right
across (X), bottoms, middles or tops (Y), backs, centres or fronts in depth (Z), or
space three or more evenly along an axis with equal gaps, keeping the two at the ends.
A whole group in the selection moves as one piece. **Array…** (the task bar's grid
button, the Edit menu or command search) copies the selection as one set in a row, a
grid or a circle that starts where it stands, with a count, spacing or radius, a
facing for circles, optional seeded variation in offset, turn and size, and
optionally one group for the set and its copies. Copies are plain objects; nothing
stays linked to the source.

A scene stores its groups as a `groups` list of `{ id, name }` and a `groupId` on
each member; a scene without groups has neither. A group has no transform or
visibility of its own, so captures, the showcase scene and releases need nothing
new. An empty group is dropped when the scene is saved, including when deleting a
model removes its last members. `arrange_playground` takes a `groups` list to make,
rename, fill, move, turn, scale, hide or dissolve groups, and its `duplicates` follow
the Objects list's rule for copies. Its `arrays` add rows, grids or circles of a model,
or copies of existing objects, with optional jitter and a group (at most 1,000 new
objects per call), and `align` and
`distribute` line up placed objects by their GLB bounds (`src/shared/scene-arrange.ts`
holds the maths both share); `playground_context` shows the groups. The
gizmo, the inspector's Centre and the agent all move a group's hidden members with
the rest. With snapping on, several objects move in whole 0.25 m steps, so objects
on the grid stay on it.

The tray is the **Assets** panel, with **Models**, **Captures** and **References**
tabs and their counts. Models is a vertically scrolling grid grouped by folder,
beside a folder tree built from the models' folders (`Workshop/Storage` nests under
`Workshop`; choosing a folder shows it and every folder below it). The agent plans a
whole asset list with `plan_models`, finds models with `list_models` (every model's
ID, name, folder and status, uncut) and moves, tags or sets the role of any number of
models with `edit_models`, each in one call and one pack write.
Search, the status chips
with counts (which filter, including **Needs changes** for models whose latest review
asked for changes) and a preview-size slider share the tray's one toolbar row; search
and the slider always stay in view, and the chips scroll sideways when the row is
narrow. The size is remembered, and the status filter is
remembered per project. Folding the tray keeps it as it was: its selection and
scroll position are there when it opens again. Models whose names share a family,
such as White Pawn and Black Rook, form a table with families as rows and kinds as
columns, two or more families side by side when they fit; other packs show cards. Only models that are
not Ready carry a status mark: a warning for needs changes, a clock for in progress,
a dashed circle for planned. Scene support models carry a layers mark in the card's
bottom-left corner at every preview size ("Scene support — left out of releases"). Ctrl/Cmd+click toggles
cards into a selection, Shift+click selects a range, Ctrl/Cmd+A selects every visible
card and Escape or a click on empty space clears it. Right-click a card, or press
Shift+F10 or the Menu key on it, for **Open in Model view**, **Add to** the current
scene, **Mention in chat**, **Rename**, **Move to folder**, the release role and
**Delete**; on a card in a multi-selection the menu acts on the whole selection, and
one confirmation lists every model being deleted. Status stays in the inspector.
Several models added or dragged into the playground together are laid out side by
side in a compact grid, spaced by each model's footprint, as one undo step, and stay
selected together; dragging them into chat inserts all their tags. Click a pack or model reference to view it
full size with its whole note; the arrow keys step through that section's references.

Select a model in the tray to rename it, change its status, brief and tags, or
choose a saved version in the model inspector. **Versions** is a filmstrip of every
version's thumbnail, newest last, with a dot for its latest review verdict (green
approved, amber needs changes); click a frame or use the arrow keys to select it.
**Import version** adds a GLB or FBX as a new version. Below it, the latest review
shows its verdict, findings and earlier reviews; the brief reads as three lines and
opens fully when focused; triangles are a meter against the model's effective
budget, with a field to give the model its own, and materials a meter against its
acceptance; the pack rules fold to one chip when they all pass; and the turnaround sheet
fills the panel. Complexity, Textures, Release and Provenance are collapsible
sections that remember whether you opened them. Ask CatKit to edit that model to create a
new version. When the agent marks a model ready, a separate reviewer model first
judges the selected version's renders and close-ups against its brief; defects
keep it in progress and go back to the agent. If the reviewer can't run, the model
stays in progress unless the agent setup says to mark it ready; if the automatic
checks can't run it stays in progress regardless. Ready belongs to one revision: a
review doesn't mark a model ready if another revision was selected while it ran, and
selecting a version no review approved takes a ready model back to in progress. The review result
names the reviewer and lists the images it saw, saved under `reviews/` in the pack,
including the other models and references it chose to open for comparison.
A review of several models is one board with a tile per model: a tile that
needs changes shows its number of findings, and a dashed tile with a clock mark
is a verdict carried over from an unchanged earlier review.
Setting the status yourself skips this. New assets with a recognizable shape start from one concept image, which
asks for your approval like any paid generation. Deleting a model asks first, showing the model, its version count and how many
objects in each scene use it, which are removed with it.
The Scene controls create, duplicate, rename, and delete scenes; a pack keeps at
least one scene. Click a capture in the Captures tray to view it full size. Captures
select like model cards, and right-clicking one (or Shift+F10) offers **View**,
**Copy image**, **Copy path**, **Save as…**, **Show in folder**, **Mention in chat**,
**Cite in chat…** (both link the capture's path, which the agent opens with
`read_capture`), **Use as pack reference**, **Rename…** and **Remove…**. A
multi-selection keeps Copy paths, Mention, Cite, Use as pack references and Remove,
with one confirmation. **Save as…** follows `CATKIT_SAVE_DIR` like the other exports.
Removal updates the library; original files remain on disk for existing links.
Backups retain those files; releases include only each piece's selected version.

The chat header names the conversation and its scope, shows its spend, and has
**New**, a history button that restores archived conversations, and a **…** menu to
rename or archive the current one. While the agent works, its turn shows as a step
list that folds to one line when the batch finishes; you can open or fold it either
way.

**Settings** (the gear in the app bar, or Ctrl ,) has **Appearance** (dark or light
theme), **Connections**, **Shortcuts** (every keyboard shortcut; Help ▸ Keyboard
shortcuts opens it) and **Profile**. **Connections** shows whether Codex is signed in, saves the
Anthropic, OpenRouter and OpenCode Go keys in `providers.json` and starts
Blender; the connections in the app bar show their status as lights and open this
section. **Profile** records your name, website, default license and
attribution notes. The agent reads them to fill in the provenance of models it
makes for you, and leaves provenance that credits another source alone. The
profile is saved as `profile.json` beside the provider keys and is not part of
project backups.

The Playground inspector sets the scene's look. Drag the sun on the **Sun** dial,
a top-down view with the Front camera at the bottom: the angle picks where light
comes from, the distance from the centre how low it sits, and the dark line shows
where shadows fall. Arrow keys nudge it (Shift for 1°). Moods are starting points.
Sliders preview in the viewport while dragged and save once on release, so a drag
is one undo step; the number beside each slider takes exact values. Colour fields
(sun, sky, terrain, water, lights, particles) do the same: the viewport follows the
picker, and the colour saves once when the picker closes. Placement and
fine-tuning settings sit under the small disclosures in each section.

The eye beside each object hides or shows that instance. Visibility is saved,
undoable, and applies to captures as well as the viewport. Hidden instances stay
in the outline but are excluded from picking, framing, and camera focus.

### Instance colours

One model can stand in a scene several times in different colours without a
separate model per colourway. `arrange_playground` gives an addition, update or
duplicate `colors` by slot, and `playground_context` lists each placed model's
slots under `modelColors`. A model on a project palette has one slot per palette
colour its faces use, named after that colour (`Body`, `Trim`); the copy gets its
own atlas with that column repainted, so a pawn's body can change while its face
and blush stay. A value is a hex, or `{color, shadow, highlight}` to match a
palette entry exactly; with a hex alone the swatch keeps its original
light-to-dark ratio. A material without a palette atlas is one slot named after
the material, and its colour is replaced. A textured material is scaled so its
average comes out as the colour, which tints the whole texture; a card material's
average counts only the texels it shows. A null value
resets a slot, `colors: null` resets the copy, and duplicates start with their
source's colours. The model, its GLB and its other copies never change.

The viewport, the path tracer, captures, the showcase GLB and the store images all
show the overrides. Copies with the same colours share one repainted
atlas, and a recoloured copy leaves the repeated-asset instancing batch.

You can set them by hand too. Selecting a placed model lists its colour slots in the
inspector, recoloured or not, each a swatch that opens a picker: drag the square
or the hue slider, type a hex, or take one of the project palette's colours. A
dragged or typed colour is a hex alone; a palette colour is set exactly, shadow and
highlight included. The viewport previews while the picker is dragged and saves
once on release, so a drag is one undo step. Each slot has its own reset, and
**Reset colours** puts the copy back. With several copies of one model selected a
change applies to all of them as one step, and a slot where they differ shows a
hatched swatch; copies of different models show no colours. The inspector marks
a textured slot "tints texture" and counts unnamed materials. Limits: voxel strips
and other image textures are tinted as a whole rather than per colour; vertex
colours multiply the new colour; and an unnamed material can't be addressed.

Models support embedded image textures, including color, normal, roughness,
metallic, occlusion, and emission maps. The model inspector’s Textures section
shows the selected GLB’s embedded PNG/JPEG/WebP maps and opens them at full size.
Compressed or external images are counted but not previewed there. Procedural
Blender shaders must be baked or converted to image textures for GLB export;
plain material colors are not image textures. The UV/texturing skill covers this
workflow and exported-model verification.

To paint artwork onto an existing model, open **Model**, choose **Annotate**,
circle the area, and send a request such as "Paint a smiley face here. Preserve
the existing artwork outside the marked area." The agent can edit image pixels
through Blender, keep the existing UVs and geometry, and save a new version with
the texture embedded in its GLB. The previous version remains available. An
annotation identifies the visible area and model parts; it is not a texture
brush or an exact UV selection. It needs Blender installed.

`pnpm eval:agent texture-paint` runs this request live in its own test pack, with the
development agent running and Blender installed.

The model inspector also shows the selected GLB's triangle and exported vertex
counts, differences from its parent version, dimensions, materials, image/file
sizes, and heaviest parts. Expand **Geometry and texture details** for the full
report; use **Wireframe** in Model view to inspect triangle density. UV seams and
hard edges can increase exported vertices without adding triangles. Mesh parts
are not measured GPU draw calls, and compressed image bytes are not GPU memory.
The agent's `model_complexity` tool uses the same calculation, including version
comparisons, without opening Blender.

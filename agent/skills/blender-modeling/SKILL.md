---
name: blender-modeling
description: Create or reshape CatKit geometry with Blender Python, including a model's first GLB revision, structural edits, modifiers and pivots. Use material and UV skills for surface-only changes.
---

# Blender modeling

Choose geometry for the requested silhouette, construction and runtime budget.
Avoid automatic subdivision or a universal modifier stack for every object.
For polished stylized work, `polished-stylized` explains when bevels and
subdivision are the look itself.

## Tool contract

- Read the pack and identify the target model. Use `plan_model` if it has no
  brief yet; `blender_create_model` makes its first geometry and
  `blender_refine_model` edits the selected revision.
- **Author in Blender Z-up:** locations are `(X, Y, Z)` and dimensions are
  `(width, depth, height)`. Standing props rise along +Z from ground Z=0. The
  exporter converts to GLB/playground Y-up automatically; never pre-rotate to
  Y-up. For example, a 2 m post has Z dimension 2 and center Z=1.
- Supply focused Python using `bpy`, with imports in each call. The tool creates
  an isolated temporary scene, exposed as `catkit_scene`, and handles import,
  export and revision storage. Each revision saves its script. Change a model
  with `blender_refine_model` `edits`: exact replacements in the selected
  revision's script from `pack_context` model details, covering only the lines
  that change; the patched script reruns and is saved whole. Plain `code` runs
  on the selected revision's saved Blender source instead, preserving
  modifiers, nodes and packed images (GLB-only revisions import the GLB);
  inspect existing objects/modifiers before applying new ones. Each refinement
  saves a new revision with its parent ID. To branch from an earlier version,
  select it with `edit_model.selectedRevisionId`, then refine. Never resend or
  recreate a whole asset just to change one part or its surface treatment.
- Call `blender_create_model` only for a model with no revisions; restart one
  with `blender_refine_model` `code` and `rebuild: true`.
- For a set, kit or family (colourways, sizes, modular pieces), write the shared
  construction once as a pack module with `pack_module`: a one-line docstring,
  then functions taking what varies (palette colors, sizes, options). Each
  model's script imports it and stays a few lines, e.g.
  `from chess_pieces import build_piece` then `build_piece("knight", color="Ivory")`.
  Modules see the same globals as scripts (`bpy`, `catkit_scene`, the `catkit_*`
  helpers) and may import each other. `pack_context` lists modules and the
  models importing them; pass `module` to read one whole before editing it.
  Change a module with `pack_module` `edits`; it rebuilds nothing, so rerun each
  model it lists with `blender_refine_model` `edits: []` and review the previews.
- Pass a concise revision description as `note`. Use `referenceIds` when code needs stored texture images;
  the job exposes their temporary filenames through `catkit_references[id]`.
- Operate only on the current work scene and its objects. Do not switch scenes,
  reset Blender, delete all `bpy.data` objects, remove unrelated datablocks, or
  write scene import/export or application shutdown code. Isolation is an operational
  convention, not permission to alter the user's other Blender work.
- Discover imported object names from the work scene instead of assuming default
  names or variables from an earlier call. Name new objects by their role.
- Let errors expose unavailable Blender APIs, and print what you need to know from a
  script. Do not repeat the same failed call unchanged.

## Construction decisions

Block out major masses first. Put geometry where it changes silhouette, an
opening, an attachment, a material boundary or a deformation. Keep unrelated
parts separate when they need independent movement or materials.

Use primitives for simple volumes, explicit mesh/bmesh construction for precise
profiles, and curves for continuous swept forms. A Boolean is useful for a real
cut; it is not a substitute for checking the resulting topology. Hidden overlap
between assembled rigid parts can be acceptable, but coplanar faces, accidental
internal surfaces and duplicate shells create shading or export problems.

Derive adjoining parts from shared measurements instead of independently guessed
centers. Define floor/seat heights, wall bounds, eave/ridge heights and connection
endpoints once. A vertical support from `bottom` to `top` has height
`top - bottom` and center Z `(bottom + top) / 2`; changing a footing must also
update its supported posts and deck. Move an entire assembly for grounding,
not just its base. Use small intentional overlaps inside joints; visible air
gaps and coplanar fighting are defects. Metal corner fittings should bind the
adjoining faces, and wheel rims should cover the intended rolling surface.

A fitted outer part such as armour, a shield, a fender or clothing need not
follow every curve of the body beneath it: a shield can wrap around while staying
straight from top to bottom. Offsetting the body by a constant distance leaves
mounting edges floating; taper the clearance to the attachment points, and move
straps, rings and fasteners with the part they hold. Before choosing an offset
to fix z-fighting, check the other parallel faces nearby; an arbitrary small
nudge can fix one pair and land on another. When widening an opening, decide
which corners, wall junctions and silhouette edges must stay fixed; shrinking a
support evenly on both sides can expose buried ornaments or open a corner slot.

When resizing a group of features such as eyes, nose and mouth, scale their
sizes and the distances between them about one shared centre. Scaling each
about its own origin keeps the old spacing and changes the expression. Do not
squash a head or housing unevenly to meet a dimension; its features distort
with it.

For swept/extruded shells, connect each profile segment across the extrusion,
then close the front/back perimeter and both terminal edges. Do not put caps
between every segment: those create internal walls while leaving perimeter
holes. Mirror winding correctly and inspect normals. An arch needs an ordered,
non-self-intersecting contour; a concave opening cannot be approximated by an
unordered single polygon. Check side/rear support contacts and roof edges before
adding ornaments. Spend remaining geometry budget on missing structure, not
surface clutter. A facade that photographs well is not a finished whole building.

Set dimensions and scale deliberately before beveling. Choose bevel width in
relation to the object, not a fixed world-space recipe. Add subdivision only if
the shape and topology benefit. Modifier order depends on the intended result;
check the evaluated mesh and exported triangle count.

Keep pivots appropriate to use: ground contact for a placed prop, a hinge for a
door, an attachment point for an accessory. Declare any pivot but the bottom centre
as `acceptance.pivot` with its reason, such as `{"x": "min", "reason": "door hinge"}`
for a door hinged on its left edge, or `{"y": "max", "z": "any", "reason": "mounts on
a wall"}` for a wall lamp. The checks and the pack check then hold the model to that
point of its bounds; without it, the pack check fails anything off the bottom centre.

For a mount or a snap joint use `catkit_spot("lamp", at=(0, 0, 2))`. This exports
`socket_lamp` in the GLB. Names are unique lower-case words with optional numbers or
side suffixes like `end_R`. Set `out=(1, 0, 0)` for a right end (default front, −Y).
Use `part=arm` for a hinge, with local coordinates. Require the exported names in
`acceptance.requiredParts`.

For a modular kit, every piece shares one grid and one pivot, so pieces placed at whole
cells meet without gaps. Pick the cell first, such as 2 m long and 3 m tall for walls,
and declare it on every piece as `acceptance.grid`, with the shared corner as its pivot:
`{"grid": {"x": 2, "z": 3}, "pivot": {"x": "min", "y": "max", "reason": "kit corner"}}`.
Leave out an axis that doesn't tile, such as a wall's thickness, or where a part has to
overhang. Build a corner and a straight piece from one pack module, then place them in
the playground at whole cells and look at the joints before making the rest.

Preserve agreed dimensions during
refinement. Do not rotate the asset solely to flatter a particular review camera.

For a whole-asset orientation or scale correction, transform the work scene's
top-level roots around the intended pivot, including their positions. Rotating
each mesh's local Euler angles only turns its parts in place; it does not rotate
the assembled asset. Preserve parent-child relationships and avoid applying the
same world transform to both a parent and its children.

## Robust Blender Python

Prefer data APIs or bmesh when an operator depends on an interactive editor.
When operators are needed, set object mode, selection and active object explicitly
inside the work scene. Recalculate normals with supported bmesh operations when
needed; do not rely on removed `mesh.normals_make_consistent` or
`Mesh.use_auto_smooth`. Preserve deliberate sharp edges and custom shading.

Smooth shading must not round a flat face into its neighbours. `shade_smooth()`
on a whole cylinder, barrel or wheel shares normals across the rim, so the caps
look domed and the sides lean. Follow it with `mesh.set_sharp_from_angle(angle=
math.radians(30))`, or mark the rim edges sharp: the caps then export flat and
the sides radial. A dome's profile needs a final ring that turns flat at the
apex; a conical last step stays pointed however many segments it has.

After removing an object datablock, stop using that Python object reference;
`continue` the loop or collect replacements separately. Blender invalidates the
reference immediately. Preserve CatKit palette UV layers during cleanup:
`CatKitBase` at UV0 and `CatKitPalette` at UV1 keep the shared atlas consistent
across exported meshes. Do not delete maps merely because no material node names
them. Iterate stable layer names and reacquire layers if removal is necessary
for an intentional custom UV workflow.

For topology cleanup, use tolerances relative to the asset's scale. Merging every
nearby vertex can destroy thin parts or separate shells. Check degenerates and
normal direction; a watertight mesh is only required for uses that need one.
Keep deformation topology and shape keys intact when refining rigged assets.

## Finish the pass

Look at the exported-GLB preview returned by create/refine, then correct
observable failures. Use `blender_inspect_model` for additional views or a full
report when needed.
Follow `blender-materials` or `blender-uv-texturing` where the requested finish
requires them. A successful export creates an in-progress revision; apply
`asset-review` before making a completion claim.

## Ground tiles

Use `catkit_tile("Bank", size=8, heights=rows, kinds=kinds, materials={"g":grass,"s":sand})`
for square ground. For 8×8 quads supply 9×9 corner heights in metres and 8×8
material keys, rows from −Y to +Y, columns from −X to +X. Declare
`acceptance.grid: {x:8,y:8}` and `edges: {xMin:"rise",xMax:"rise",yMin:"low",yMax:"high"}`.
The origin is the cell centre at level zero. Match every vertex of like edges
on a 1/16 m grid, even on straight edges. Hand-build vertical steps.

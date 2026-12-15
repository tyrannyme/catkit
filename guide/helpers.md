# Blender helpers: every `catkit_*` name in a script, with its parameters

Model scripts and pack modules have all of these without an import. `help(catkit_soften)` prints a
helper's whole description, and the skill named with each group shows them at work.

These names are values: `catkit_scene` is the scene to build in, `catkit_palette` the palette the
build was given, `catkit_references` its reference files by ID, `catkit_output_dir` a folder for
files the script needs for itself, and `catkit_source_vox` the model's MagicaVoxel file, if any.

## Edges, detail textures, decals and faces

Skill: `blender-materials`.

- `catkit_soften(obj, radius, segments=3, angle=40)`: Round every edge sharper than `angle` degrees and shade the object smooth.
- `catkit_detail_uvs(obj, along='Z')`: Box-project UVs in metres into the CatKitDetail layer, the first UV map.
- `catkit_detail_material(name, color, kind, tile=None, strength=None, roughness=None, metallic=None, seed=0, size=512)`: A Principled material with tiling detail: `kind` is wood, planks, fabric, stone, metal, brushed, leather, skin, plastic or fibre.
- `catkit_apply_modifiers(obj)`: Bake an object's modifier stack into its mesh, without editor context.
- `catkit_paint_image(name, shapes, size=1024, background='#ffffff')`: Paint flat artwork into an image: faces and eyes, emblems, tattoos, labels, and with background=None the cut-out leaves, blades and fronds of foliage cards.

```text
Coordinates run 0-1 across the image, x to the right and y up, the same as
UVs. Each shape is a dict with a "color", an optional "alpha", an optional
"to" colour for a vertical gradient from the shape's bottom ("color") to its
top ("to"), an optional "soft" edge width in image widths for blush and
glows, and one of:
  "ellipse": (cx, cy, rx, ry), with an optional "angle" in degrees;
  "stroke": [(x, y), ...] with a "width", one number or a list along the
            points, for lash lines, brows, mouths, outlines, blades and stems;
  "polygon": [(x, y), ...], filled.
Colours are display hex or, in a pack with a project palette, its colour
names with an optional ".shadow" or ".highlight". Edges are antialiased and
later shapes paint over earlier ones. background=None starts transparent:
only the shapes are opaque, and the colour of their edges is carried into
the transparent texels so filtering leaves no dark or white fringe. To paint
these shapes straight onto a model, use catkit_paint_surface(obj).decal.
A shape takes time by the area it covers, so hundreds of small ones are fast.
There is no shape for text: letters are cleanest as Blender text objects,
and the guide's blender page has a recipe.
```

- `catkit_project_uvs(obj, rect, axis='-Y', layer='CatKitDecal')`: Project UVs straight along a world axis so a painted image lands on a known area.
- `catkit_face_layer(head, rect, name='Face', size=1024, lift=None, roughness=None)`: Painted face states, such as a blink, that open over the head's own paint.
  - `layer.patch(names, box, shapes, grow='down')`: One painted state, opened by the expression or expressions it names.
  - `layer.save()`: Build the patches and return the mesh that holds them, to attach to the head bone.

## Turned shapes and the shared palette

Skill: `stylized-low-poly`.

- `catkit_make_palette(palette=None)`: The palette as one small texture and material, for catkit_assign_palette.
- `catkit_assign_palette(obj, atlas, color_name, axis='Z', gradient=True, faces=None, local=False)`: Give an object, or the faces in `faces`, one palette colour; gradients follow the model's world X/Y/Z.
- `catkit_replace_palette_color(objects, atlas, color_name, to=None)`: Move the faces on one palette colour to the colour around them, or to `to`.
- `catkit_profile_mesh(name, rings, segments=10, cap=True)`: Z-up surface of revolution from (height, radius) rings along its outline: steps and recesses too.

## Tubes, hair and ground tiles

Skill: `blender-modeling`.

- `catkit_tile(name, size, heights, kinds, materials, *, triangulate=False)`: Square ground tile.
- `catkit_sweep(name, points, width, thickness=None, up=(0, 0, 1), sides=12, samples=48, caps=('round', 'point'), closed=False)`: A smooth tube through `points` (at least two world positions), about 2 x sides x samples triangles (1,200 by default).
- `catkit_center()`: Move the whole model so its footprint is centred on the origin and its lowest point is at Z=0.
- `catkit_hair(name, center, radius, length, wave=0.6, flare=0.35, clumps=16, bangs=7, bang_length=0.85, front_locks=1, part=0.0, seed=0, material=None)`: Layered stylized hair for a head: a scalp cap, a back volume and wavy chunks.

## Gears, beams, boxes and gems

Skill: `blender-generators`.

- `catkit_generators.gear(name, *, teeth=12, radius=0.5, thickness=0.12, tooth_height=0.07, location=(0, 0, 0))`: Add a solid spur gear, centered on location, with its axle along Z.
- `catkit_generators.beam(name, *, profile='I', width=0.3, height=0.4, length=2.0, wall=0.05, location=(0, 0, 0))`: Add a structural BOX/U/L/I/T beam; its long axis is Y.
- `catkit_generators.rounded_box(name, *, size=(1, 1, 1), radius=0.1, segments=4, location=(0, 0, 0))`: Add a rounded cuboid, centered on location.
- `catkit_generators.gem(name, *, radius=0.35, table_radius=0.18, crown_height=0.18, pavilion_height=0.3, sides=12, location=(0, 0, 0))`: Add a faceted gem around location; crown faces +Z.

## Looking for joints

Skill: `blender-modeling`.

- `catkit_contact_hotspots(scene, limit=9, findings=())`: Pick up to limit places where parts cross or stop short of panels, with a clear camera for each.

## Building from a drawing, and joining parts

Skill: `reference-to-model`.

- `catkit_views(image, sides=('front', 'left', 'back'), height=1.0)`: Fit the figures on a model sheet to a model `height` metres tall, standing on z=0 and centred on x=0.
  - `view.pixel(point)`: Sheet pixel (x, y) of a world point, y down from the top.
  - `view.span(z, at=0.0)`: The drawing's extent at height z across this view, in metres along its right direction: (start, end) of the run of figure pixels nearest to position `at`.
  - `view.color(point, radius=3)`: The drawing's colour at a world point, '#rrggbb' (the median of a few pixels): pick a part's colours for catkit_project_views(palette=...).
  - `view.width(z, at=0.0)`: (width, middle) of span(z, at): a ring's size and centre along this view.
  - `view.mirrored()`: The other profile, for a model symmetric across x=0: a drawing of one side reused for the opposite side.
- `catkit_loft(name, rings, sides=6, caps=('open', 'flat'), spin=0, axis=None, profile=None)`: A low-poly tube through `rings`, each (centre, width, depth): the ring's full extent across the model and front to back.
- `catkit_panel(name, rows, outward=True)`: A sheet through rows of world points (each row the same length): hair locks and back panels, fringes, cards.
- `catkit_join(name, parts)`: Join parts into one mesh, keeping a vertex group named after each part, for catkit_atlas_uvs(focus=...) and later edits by part.
- `catkit_drop_hidden(obj, lowest=-20, rays=96)`: Delete the faces no camera can see from anywhere above `lowest` degrees of elevation: parts inside a sleeve, a collar or the hair.
- `catkit_atlas_uvs(obj, focus=(), focus_scale=2.0, margin=0.004)`: One UV atlas for the joined model: every part unwraps into continuous islands along its seams (catkit_loft marks one down each part's back and around its ends), at one texel density.
- `catkit_project_views(obj, views, size=256, name=None, sharpness=4.0, weights=None, palette=None, tolerance=0.2)`: Paint `obj`'s UV atlas from the views and return the image (size x size).
- `catkit_view_material(name, image)`: An unlit material showing the projected atlas smoothly filtered: the drawing's painted light is all the light.
- `catkit_fit_check(obj, views)`: How well the model's silhouette matches each drawing: returns {side: IoU}, 1.0 a perfect match.

## Painting by place on the model

Skill: `surface-painting`.

- `catkit_paint_surface(obj, size=1024, own=None, name=None)`: Paint an object (or a list sharing one texture) by place on the model: make masks, paint through them and call save().
  - `surface.extent(mask)`: The world box, (low, high), of the texels a mask covers, such as one part's.
  - `surface.part(*names)`: 1 on the named objects, materials or vertex groups (parts from catkit_join, bones of a rig).
  - `surface.color_like(color, within=0.12, smooth=2)`: 1 where the texture's current colour is near `color` (display hex), fading to 0 at `within`.
  - `surface.painted(label)`: The mask an earlier labelled step painted, to give it gloss or relief too.
  - `surface.colors(count=8, mask=None)`: The texture's main colours as (display hex, share of the masked surface), largest first.
  - `surface.box(low, high, soft=0.0)`: 1 inside the world-space box from `low` to `high` (x, y, z), fading over `soft` metres.
  - `surface.sphere(center, radius, soft=0.0)`: 1 within `radius` metres of `center`, fading over `soft` metres.
  - `surface.line(points, width, soft=0.0)`: 1 within width/2 of a polyline through world points: stripes, seams, scratches, strands.
  - `surface.facing(direction, start=0.2, full=0.7)`: How much each texel's surface faces `direction` (x, y, z): 0 below `start`, 1 above `full`.
  - `surface.height(full, none)`: A ramp along world Z: 1 at z=`full`, 0 at z=`none`.
  - `surface.noise(scale, seed=0, octaves=3)`: Smooth world-space noise in 0-1 with features about `scale` metres across, continuous over seams.
  - `surface.cavity(reach, rays=8)`: Ambient occlusion: 0 in the open, toward 1 where the model encloses the surface within `reach` metres.
  - `surface.edges(width, angle=30)`: 1 along convex edges sharper than `angle` degrees, fading over `width` metres: chipped paint, worn corners.
  - `surface.paint(color, mask=None, alpha=1.0, label=None)`: Paint `color` (display hex) over the masked texels.
  - `surface.recolor(color, mask=None, shading=1.0, label=None)`: Change the masked texels to `color` (display hex), keeping their light and dark variation.
  - `surface.roughness(value, mask=None, label=None)`: Set roughness (0 mirror-like, 1 matte) on the masked texels; saved as a glTF roughness map.
  - `surface.metallic(value, mask=None, label=None)`: Set metallic (0 or 1 for real surfaces) on the masked texels; saved as a glTF metallic map.
  - `surface.relief(depth, mask, label=None)`: Raise (positive) or sink (negative) the masked surface by `depth` metres, as a normal map: seams, stitches, grooves, embossing.
  - `surface.detail(kind, mask=None, tile=None, strength=None, seed=0, label=None)`: Add a tiling surface pattern (catkit_detail_material's kinds: fabric, leather, wood, metal...) to the masked texels' relief, laid in world space so it keeps one scale across parts and seams.
  - `surface.decal(shapes=None, rect=None, axis='-Y', image=None, mask=None, label=None)`: Paint artwork onto the model as seen from one side: a face, an emblem, a label, a scar.
  - `surface.save(pad=8)`: Write the painted maps into the model's material and report what each step covered.

## Scanned materials from Poly Haven

Skill: `polyhaven`.

- `catkit_polyhaven_material(asset_id, tile=None, resolution=None, normal_strength=1.0, uv_map='CatKitDetail', size=None)`: A Principled material from a downloaded Poly Haven texture, tiling in metres.

## Leaves, grass and vines

Skill: `foliage`.

- `catkit_cutout_material(name, image, roughness=0.8)`: A material for cards: the image's colour, its alpha cut out at 0.5 (glTF alphaMode MASK, which needs no sorting, never BLEND), drawn on both sides (doubleSided) and matte, linearly filtered.
- `catkit_card_tuft(name, material, height, width, count=5, layout='fan', lean=25, spread=None, at=(0, 0, 0), cells=None, seed=0, jitter=0.2)`: Cards standing from one base, for grass tufts, reeds, ferns, flowers and small plants.
- `catkit_card_canopy(name, material, center, radius, count, size, cells=None, seed=0)`: Cards scattered through the outer shell of an ellipsoid, for bushes, hedges and tree crowns.
- `catkit_card_strip(name, material, points, width, facing=(0, -1, 0), cells=None, cell_length=None, samples=None)`: A ribbon of cards along a smooth path, for vines, hanging moss, ivy, reeds and hair cards.

## Voxels

Skill: `voxel-art`.

- `catkit_voxels(size=1/16, palette=None)`: An empty voxel grid to fill and build; one voxel is `size` metres.
  - `grid.set(x, y, z, color)`: Set or erase (color=None) one voxel.
  - `grid.get(x, y, z)`: The voxel's "#rrggbb" colour, or None when it is empty.
  - `grid.box(start, end, color)`: Fill every voxel from start to end, both corners included.
  - `grid.ellipsoid(center, radii, color)`: Fill voxels whose centres lie inside an ellipsoid; radii may be one number.
  - `grid.cylinder(base, radius, height, color, axis='Z', top_radius=None)`: Fill a cylinder from the centre of its base along +axis; a different top_radius makes a cone or frustum (0 for a point).
  - `grid.layers(layers, key, origin=(0, 0, 0))`: Paint horizontal slices drawn as text, bottom slice first.
  - `grid.mirror(axis='X', at=0)`: Copy every voxel across the plane axis = at, in grid units: with at=0 the voxel at x=2 copies to x=-3; at=8.5 keeps the column x=8 in place.
  - `grid.move(dx=0, dy=0, dz=0)`: Shift every voxel by whole voxels.
  - `grid.paint(recolor)`: Recolour voxels: recolor(x, y, z, color) returns a colour, the same "#rrggbb", or None to erase.
  - `grid.copy()`: A copy of the grid, to change without changing this one.
  - `grid.voxelize(obj, color=None, solid=True, remove=True)`: Fill the voxels a mesh object covers, in its world position: grid coordinates times `size` are Blender metres until build moves the result.
  - `grid.build(name='Voxels', origin='bottom', scene=None)`: Mesh the grid as one object in the job scene and return it.
  - `grid.save_vox(path)`: Write the grid as a one-model MagicaVoxel file.
- `catkit_voxels_from(obj)`: The grid an object was built from, to edit and build again.
- `catkit_read_vox(path, size=1/16)`: Read a MagicaVoxel .vox file into one grid, placing every model of its scene where the file's transforms put it (first frame, hidden ones skipped).

## PS1 looks

Skill: `ps1-style`.

- `catkit_pixel_canvas(width=128, height=None, background='#808080')`: A small texture painted pixel by pixel, as PS1 artists did.
  - `canvas.fill(color)`: Paint everything, text included.
  - `canvas.unlock(x, y, w, h)`: Let later strokes paint over the text in a block again.
  - `canvas.rect(x, y, w, h, color, outline=None)`: Fill a w x h block from its top-left pixel; `outline` draws a 1-pixel border.
  - `canvas.line(x0, y0, x1, y1, color)`: A 1-pixel line between two pixel centres, both ends included.
  - `canvas.ellipse(cx, cy, rx, ry, color)`: Fill the pixels whose centres lie inside an ellipse, in pixel units.
  - `canvas.pixels(rows, key, at=(0, 0))`: Paint pixel art written as text rows; each character maps to a colour through `key`, "." leaves a pixel alone and a key of None cuts it out.
  - `canvas.text(x, y, words, color, scale=1, spacing=1, width=None, align='left', height=None)`: Write in a 3x5 pixel font (A-Z, 0-9 and . , : - + / $ % ! ? ' #): labels, price displays, keys and signs.
  - `canvas.gradient(x, y, w, h, top, bottom)`: A vertical blend from `top` to `bottom`; texture() dithers it into bands.
  - `canvas.bevel(x, y, w, h, light, dark, width=1)`: Paint a bevel instead of modelling one: `light` along the top and left edges, `dark` along the bottom and right, as if lit from the top left.
  - `canvas.noise(amount=0.12, scale=1, x=0, y=0, w=None, h=None, seed=0, color=None)`: Mottle an area: brightness wobble of +/- `amount`, in blobs `scale` pixels wide, or toward `color` when given (stains, rust, moss).
  - `canvas.grime(color='#2e2419', amount=0.6, x=0, y=0, w=None, h=None, seed=0, edges=True)`: Dirt that gathers toward the bottom of an area (and its edges): the painted-in wear that makes PS1 horror props read as old.
  - `canvas.cut(x, y, w, h)`: Cut a block out: 1-bit transparency for grilles, fences, lace and holes.
  - `canvas.uv_rect(x, y, w, h)`: (u0, v0, u1, v1) of a pixel block, for catkit_psx_fit_uvs.
  - `canvas.texture(name, colors=32, dither=True)`: Reduce to at most `colors` colours (16 for a 4-bit CLUT, up to 256), dithering blends with a 4x4 ordered pattern, and return a packed image.
- `catkit_psx_material(name, image, cutout=None, vertex_colors=False, unlit=False)`: A PS1 material: the texture point-sampled (crisp texels, exported NEAREST), no specular sheen, and no normal or roughness maps.
- `catkit_psx_uvs(obj, image, texels_per_meter=64, faces=None, layer='UVMap')`: Box-project UVs at one texel density so the texture tiles across the part at a consistent pixel size, snapped to whole texels.
- `catkit_psx_fit_uvs(obj, rect, axis='-Y', faces=None, layer='UVMap', image=None)`: Project faces straight along a world axis so their extent fills one block of the texture: a label, a face, a display or a decal painted in an atlas.
- `catkit_psx_shade(objects, light=(-0.4, -0.6, 0.7), ambient=0.6, occlusion=0.35, tint='#ffffff')`: Bake Gouraud-style light into vertex colours: a sun from `light`, an `ambient` floor, and corners darkened where other parts crowd them.

## Skeletons, clips and expressions

Skill: `character-animation`.

- `catkit_spot(name, at, out=(0, -1, 0), part=None)`: A mount in Blender coordinates, local to its optional carrying part.
- `catkit_add_clip(name, keys=None, loop=False, expressions=None)`: Add or replace a clip: keys is {part or bone: [(seconds, {"rotate", "move", "scale"}), ...]}, as differences from rest.
- `catkit_remove_clip(name)`: Remove a clip.
- `catkit_clips()`: The model's saved clips by name, with their keys and whether they loop.
- `catkit_add_skeleton(bones, meshes, attach=None)`: Give the model a skeleton: bones is {name: {"head", "tail", "parent"}}, meshes the objects whose vertex groups follow them and attach {part: bone} what rides on one bone whole.
- `catkit_add_humanoid(joints, meshes, attach=None)`: Give a character the standard humanoid skeleton, from the scene position of each joint.
- `catkit_leg_pose(side, ankle, hips=None, root=None, foot=(0, 0, 0))`: Poses for {side}UpperLeg, {side}LowerLeg and {side}Foot of the standard humanoid that put the ankle (the Foot joint) at a scene position under these Hips and Root poses, the knee bending forward, with the foot turned `foot` degrees from rest in the scene's axes whatever the leg above it does.
- `catkit_remove_skeleton()`: Remove the skeleton, leaving its meshes.
- `catkit_skeleton()`: The model's saved skeleton: its bones, meshes and attached parts.
- `catkit_add_expression(mesh, name, deforms)`: Add or replace a shape key that moves soft regions of a mesh, at rest until a clip keys it.
- `catkit_remove_expression(mesh, name)`: Remove an expression from a mesh or meshes.
- `catkit_add_vertices(mesh, at, radius, cuts=1)`: Subdivide a mesh's edges inside a region, so an expression has vertices to move there.
- `catkit_expressions()`: The model's expressions, with the meshes and vertices each one moves.
- `catkit_expression_spots()`: Close-ups for reviewing expressions: the rest pose, then each at full weight, one camera for all.
- `catkit_show_expression(name)`: Poses one expression at full weight, and the others at rest; None or "rest" for none.
- `catkit_add_bone_chain(rig, parent_bone, points, mesh=None, name='Chain', names=None, weights='auto', radius=None, part=None)`: Add bones for a tail, ears or hair to an imported rig, and weight the mesh to them.
- `catkit_mesh_part(mesh, seed, within=None, weld=0.0001)`: The connected piece of `mesh` around `seed`: a tail, an ear, a strap.
  - `part.weights()`: Each vertex group's share of the piece's weight, largest first, such as {"mixamorig:Hips": 0.7, "mixamorig:LeftUpLeg": 0.3}: the bones it rides.

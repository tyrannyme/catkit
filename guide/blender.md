# Blender scripts: the scene, the rules, the helpers and an example

## The scene

- Your code runs in an empty scene in metres, with `bpy`, `bmesh`-style imports of your own and
  `catkit_scene`. Put objects in `catkit_scene` only, and leave import, export, rendering and
  saving to CatKit.
- Z is up. The front of the model faces −Y and it stands on Z = 0 with the origin at the middle
  of its footprint. The GLB comes out Y-up with its front to +Z; never turn the model for that. A
  hinge or a wall mount is another pivot: declare it as `acceptance.pivot`. `catkit_center()` as the
  last line, before any clips, centres the finished model and stands it on Z = 0.
- Name objects by what they are, `Lid` rather than `Cube.003`: checks and `acceptance` name them.
- Use Principled materials. Image textures, plain values and vertex colours (a Color Attribute node
  into Base Color) reach the GLB and FBX; procedural nodes don't unless you bake them. Hex colours are sRGB, while Blender's colour inputs are linear.
- Parts that touch should overlap a little. Faces in the same plane flicker, and the checks report
  them, gaps and parts that float.
- `print()` output comes back with the result, up to a limit.

Use `catkit_spot("lamp", at=(0, 0, 2))` for a mount. See [named spots](kits.md#named-spots).

## Sharing code

`pack_module` saves Python that model scripts import by name. It sees the same names as a script.
Changing a module rebuilds nothing. Every model built with it then counts as outdated, also one
that uses no line you changed, and `build_models { module: "market_parts" }` rebuilds them all.
With `only: ["Cart"]` it rebuilds only those, and the others stay outdated.
Keep parts that change apart, in modules of their own, so that a change touches few models.

```python
"""Wood and iron for the market's props."""
import bpy

def linear(hex):
    values = [int(hex[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return [v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in values] + [1]

def material(name, color, roughness=0.8, metallic=0.0):
    made = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    made.use_nodes = True
    surface = made.node_tree.nodes["Principled BSDF"]
    surface.inputs["Base Color"].default_value = linear(color)
    surface.inputs["Roughness"].default_value = roughness
    surface.inputs["Metallic"].default_value = metallic
    return made

def box(name, size, at, surface, rounded=0.01):
    """A box `size` (width, depth, height) whose bottom centre is at `at`."""
    bpy.ops.mesh.primitive_cube_add(size=1, location=(at[0], at[1], at[2] + size[2] / 2))
    made = bpy.context.object
    made.name, made.scale = name, size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    made.data.materials.append(surface)
    return catkit_soften(made, rounded) if rounded else made
```

Saved as `market_parts`, a model is then short:

```python
from market_parts import box, material

# Greys stand in here: use your pack's colours.
wood, iron = material("Wood", "#909090"), material("Iron", "#505050", 0.5, 0.9)
box("Body", (0.6, 0.6, 0.5), (0, 0, 0.02), wood)
for side in (-1, 1):
    box(f"Band {side}", (0.62, 0.62, 0.05), (0, 0, 0.1 if side < 0 else 0.39), iron, 0.005)
```

## Helpers

Every script has these, and more: `guide { topic: "helpers" }` lists all with their parameters.

- `catkit_soften(object, radius)` rounds its sharp edges and shades it smooth.
- `catkit_profile_mesh(name, [(height, radius), ...], segments)` turns a profile around Z:
  barrels, pots, columns, wheels. List the rings along the outline: two at one height make a flat
  step, and heights that go back down a recess. `[(0, .2), (1, .2), (1, .15), (.6, .15)]` is a
  chimney with a hole in its top.
- `catkit_sweep(name, points, width)` makes a smooth tube or ribbon along points;
  `catkit_loft(name, rings, sides)` joins rings of different sizes. A sweep makes about
  2 × `sides` × `samples` triangles, 1,200 unless you lower them: `samples=2` for a straight pole,
  `sides=6, samples=10` for a thin bend.
- `atlas = catkit_make_palette()` and `catkit_assign_palette(object, atlas, "Wood")` share one
  palette texture across a pack. Save the colours with `project_palette`: every build gets the
  pack's only palette. With more than one, name it: `blender_create_model { paletteId: "Market" }`,
  or `paletteId` beside each model's `code` in `build_models`. The texture has one 32-pixel column
  per colour, so 16 colours fill 512 pixels. More colours are fine: the file stays tiny.
- `catkit_detail_material(name, color, "wood")` with `catkit_detail_uvs(object)` gives a surface
  grain, and `catkit_paint_surface(object)` paints by place on the model.
- `catkit_paint_image(name, shapes)` paints ellipses, strokes and polygons into a picture.
- `catkit_references[id]` is the file of each reference the build was given.

## The pack's world

The render of a build is close up on a grey stage. The game shows the same model small, in its own
light, among other things. Build a piece of the game as a scene, with its ground, its light and a
few neighbours, then save the game's camera as a shot and make it the pack's world:

`set_playground_camera { sceneId: "Night", position: [0, 3, 6], target: [0, 0.5, 0], fov: 50, shot: {"name":"Game","width":640,"height":360,"worldAt":[0,0,1]} }`

Every build then returns a second picture: the model in that scene, through that camera, at exactly
that many pixels. `worldAt` is where it stands when the scene holds no copy of it; nothing is added
to the scene. `world` in the result gives its size and middle in pixels, with a note when it is
tiny, cut off or out of the shot.

- Judge there what the game shows: whether the shape and its colours read at that size against that
  ground, and whether what should glow does. Judge construction in the first picture.
- What reads poorly wants lighter or darker colours, larger parts or fewer of them, in every model
  alike. Don't light the scene more than the game does.
- `blender_inspect_model { view: "world" }` takes the picture again after the scene changed,
  `build_models { world: true }` shows many models there at once, and `world: false` skips it.
- `update_pack { world: null }` stops the second pictures.

## Letters on a sign

Blender's own text objects give clean letters at any size, and their font is built in. A raised
letter takes about 200 triangles at the default `resolution_u` of 12 and about 50 at 2; a flat one
at 2, about 10.

```python
import bpy, math

def letters(text, height, at, surface, depth=0.002):
    """One line of raised letters facing -Y, capitals `height` metres tall, centred on `at`."""
    bpy.ops.object.text_add(location=at, rotation=(math.pi / 2, 0, 0))
    line = bpy.context.object
    line.name = f"Text {text}"
    line.data.body, line.data.size = text, height / 0.7
    line.data.align_x, line.data.align_y = "CENTER", "CENTER"
    line.data.resolution_u, line.data.extrude = 2, depth
    bpy.ops.object.convert(target="MESH")
    line.data.materials.append(surface)
    return line
```

Put `at` on the board's front face: the letters go `depth` into it and stand `depth` out of it. A
timetable is one such line per row, with `depth=0` and 1 mm in front of the board.

## Changing a model

- `blender_refine_model` patches the saved script and runs it whole, with edits such as
  `[{"oldText":"radius=0.3","newText":"radius=0.35"}]`. `pack_context { modelId }` shows the script,
  and an empty list of edits only runs it again.
- `blender_refine_model { code }` runs Python on the saved scene instead, with its objects and
  modifiers. `blender_refine_model { code, rebuild: true }` replaces the whole script.
- When someone else may be changing the model too, `blender_refine_model { expectedSelectedRevisionId }`
  refuses to build on a version you haven't seen.
- `blender_refine_model { preview: false }` saves the render's time in a build you won't look at.
  The checks and the files still take theirs.
- `blender_inspect_model` shows other views, and `blender_query_model` measures what a script asks.

# Kits: pieces that snap together, with a grid, pivots, clean joints, hinges, a test build and ground tiles

## The grid and the pivot

- Choose the cell first, such as 2 m wide and 2.4 m tall, and write it in the pack's style. Every
  piece spans whole cells along each axis that tiles; trim, sills and frames stay inside them.
- Put the pivot where the grid lines cross, at the same place on all pieces of a kind: a wall starts
  at one end, on its centre line (x from 0 to 2, y around 0); a floor, which turns in place, has it
  in the middle. Quarter turns then land on the grid again.
- Declare both, so the checks measure every build:
  `acceptance: { grid: { x: 2, z: 2.4 }, pivot: { x: "min", y: "center", reason: "Starts at a grid point" } }`.
  Leave an axis out of `grid` if the piece must overhang there.

## Joints

Two faces in the same place flicker in an engine, and come out black in some renderers, even where
one colour meets another in the dark between two pieces.

- Leave out the faces a joint always hides: the ends of a wall, the top of a drum another stands on.
- Where a piece can also stand at the edge of a build, cover its open end with another piece. A post
  a little wider and taller than the wall hides every corner, so no two walls have to cross there.
- Where a face must stay, let the pieces differ by a visible step, 5 mm or more, or let a rim or
  collar of one reach over the other. Never leave them in one plane.

## Parts that code turns

A door, lid or roof that opens is an object of its own whose origin lies on the hinge line. Move the
mesh, not only the object: the part turns about its origin. Parent it to the piece, name it for what
it does, such as `DoorHinge`, and ask for it in `acceptance.requiredParts`.

It arrives in the engine as a node of that name, with clips or without: turn the node, and say in
the brief which way and how far. Only in an FBX with clips it hangs from a bone, `DoorHinge_joint`:
turn that. An upright hinge turns about Z in Blender and Y in the GLB and in engines. A GLB opened in
Blender turns by quaternions: set `rotation_mode = "XYZ"` before `rotation_euler`, which does nothing
until then.

```python
"""A hut kit on a grid of 2 m, 2.4 m tall. Walls and doorways start at a grid point and run along X."""
from math import pi
import bmesh
from mathutils import Matrix
from market_parts import box, material

# Greys stand in here: use your pack's colours.
FRAME, PANEL, DOOR = "#707070", "#c0c0c0", "#404040"

def open_ends(piece, *ends):
    """Leaves out the faces at these places along X, which the next piece hides."""
    mesh = bmesh.new()
    mesh.from_mesh(piece.data)
    hidden = [face for face in mesh.faces
              if any(all(abs((piece.matrix_world @ vertex.co).x - end) < 1e-4 for vertex in face.verts)
                     for end in ends)]
    bmesh.ops.delete(mesh, geom=hidden, context="FACES")
    mesh.to_mesh(piece.data)
    mesh.free()
    return piece

def run(name, start, end, deep, low, high, surface):
    """A beam or panel along X, open at both ends."""
    size, middle = (end - start, deep, high - low), ((start + end) / 2, 0, low)
    return open_ends(box(name, size, middle, surface, 0), start, end)

def wall():
    frame, panel = material("Frame", FRAME), material("Panel", PANEL)
    return [run("Sill", 0, 2, 0.22, 0, 0.2, frame), run("Panel", 0, 2, 0.16, 0.18, 2.22, panel),
            run("Beam", 0, 2, 0.22, 2.2, 2.4, frame)]

def doorway():
    frame, panel = material("Frame", FRAME), material("Panel", PANEL)
    parts = [run("Panel left", 0, 0.52, 0.16, 0.02, 2.22, panel),
             run("Panel right", 1.48, 2, 0.16, 0.02, 2.22, panel),
             run("Beam", 0, 2, 0.22, 1.98, 2.4, frame),
             box("Jamb left", (0.1, 0.2, 2), (0.5, 0, 0), frame, 0),
             box("Jamb right", (0.1, 0.2, 2), (1.5, 0, 0), frame, 0)]
    door = box("DoorHinge", (0.88, 0.06, 1.95), (1, 0, 0.01), material("Door", DOOR))
    hinge = Matrix.Translation((0.56, 0, 0))
    door.data.transform(hinge.inverted() @ door.matrix_world)
    door.matrix_world = hinge
    return [*parts, door]

def post():
    return [box("Post", (0.26, 0.26, 2.46), (0, 0, 0), material("Frame", FRAME))]

def placed(piece, x, y, quarters=0):
    """Stands a piece at a grid point in a test build, turned about its pivot."""
    for part in piece:
        turned = Matrix.Rotation(quarters * pi / 2, 4, "Z") @ part.matrix_world
        part.matrix_world = Matrix.Translation((x, y, 0)) @ turned
```

## Snap points: markers, sockets and attachment points

An empty reaches the GLB and the FBX as a node without a mesh, at its place and turn; Godot makes it a
Node3D. Use one wherever code attaches or lines something up: a hand, a lamp's light, the end of a
rail. Name it for that, list it in `acceptance.requiredParts`, and parent it to a part that moves if
it should follow.

```python
import bpy

def marker(name, place, turn=(0, 0, 0), part=None):
    """A named point for code to use; `place` and `turn` are relative to `part`."""
    point = bpy.data.objects.new(name, None)
    point.location, point.rotation_euler, point.parent = place, turn, part
    catkit_scene.collection.objects.link(point)
    return point

marker("SocketLamp", (0, -0.1, 1.8))
```

## The test build

`prepare_release { godot: true }` loads the pieces in Godot, if you have it, and measures each one's
size, pivot and collision there.

The checks see one model at a time, so a flaw between two pieces passes them all. Build one more
model from the same functions, put together as a game would: now the checks look for flickering
faces and gaps at every joint, and the render shows whether the seams are clean.

```python
from hut_kit import doorway, placed, post, wall

for x, y in ((0, 0), (2, 0), (4, 0), (4, 2), (0, 2)):
    placed(post(), x, y)
placed(doorway(), 0, 0)
placed(wall(), 2, 0)
placed(wall(), 4, 0, 1)
placed(wall(), 0, 0, 1)
```

- Include every kind of joint once: in line, round a corner, stacked, and the open edge.
- It doesn't ship: `edit_model { modelId, role: "scene-support" }`.
- Rebuild it with the pieces after each change to the module: `build_models { module: "hut_kit" }`.
- Then place the finished pieces in a scene with `arrange_playground`, whose `arrays` repeat a piece
  at the grid's spacing: that proves the pivots as well. Scenes are Y-up, so what was +Y in Blender
  is −Z there.

## Named spots

Give each joint or mount a spot in the model script. Positions use Blender metres.
The default orientation matches the piece. Set `out` to the outward normal of a joint.

```python
catkit_spot("light", at=(0, 0, 2))
catkit_spot("end_L", at=(-1, 0, 0), out=(-1, 0, 0))
catkit_spot("end_R", at=(1, 0, 0), out=(1, 0, 0))
```

These export as Empty nodes named `socket_light`, `socket_end_L` and `socket_end_R`.
Use unique lower-case words, underscores, numbers and optional side suffixes like
`_L`, `_R` or `_FL`. Include the exported names in `acceptance.requiredParts`.
For a hinge, pass `part=arm` (object or name) and give the position and direction in
that part's local coordinates. Keep the scale at one. In the GLB, +Y is up and +Z points out.

## Assemble the kit

In a scene, supply `attach` instead of a position. For example, add a lamp with
`{"modelId":"Lamp","attach":{"to":"<post object ID>","spot":"socket_light"}}`.
The lamp origin and axes match the spot. With `"with":"socket_base"`, the two
spots face each other with their ups aligned. Use the same `attach` in an update
to change the mount, or `null` to detach. Moving just the lamp also detaches it.

For a whole run, save these arrays as `run.json` and run
`catkit scene arrange Yard --arrays @run.json --pack Garden`.

```json
[
  {
    "shape": "chain",
    "position": [0, 0, 0],
    "spot": "socket_end_R",
    "with": "socket_end_L",
    "count": 4,
    "run": [
      { "modelId": "Fence", "count": 3 },
      { "modelId": "Corner", "count": 1 }
    ]
  },
  { "shape": "spots", "modelId": "Lamp", "onto": "Fence", "spot": "socket_light*" }
]
```

The first piece starts at the given position. The chain repeats the run four times,
then the second array fills each free matching spot on every Fence. A trailing
`*` matches a prefix. Read `fit` in the result or in `playground_context` to check
the joins. After changing a model's spots, use `catkit scene arrange Yard --pack Garden --reseat`.

## Ground tiles

Plan a square cell with `acceptance.grid` and name its sides in Blender axes.
For an 8 m bank use the following acceptance criteria.

```json
{
  "grid": { "x": 8, "y": 8 },
  "edges": { "xMin": "rise", "xMax": "rise", "yMin": "low", "yMax": "high" }
}
```

The origin is the cell centre at level zero, even for a raised tile.
Rows run from −Y (front) to +Y (back), columns from −X to +X. For 8×8
quads, give 9×9 corner heights in metres and 8×8 material keys. The helper
rounds heights to sixteenths of a metre. For example, with the
[material helper](blender.md) in scope, build the bank like this.

```python
stone = material("Stone", "#888888")
rows = [[y / 8] * 9 for y in range(9)]
catkit_tile("Bank", size=8, heights=rows, kinds=["s" * 8] * 8, materials={"s": stone})
```

For a game that has to be small, add `triangulate=True` to tiles with bent quads, if the game packs
meshes in a format of its own and shades ground flat. Each triangle then has its own flat normal, so the format
can leave normals out, work them out from the corners, and keep one vertex for each corner. Sixteen
rolling tiles of 8×8 quads took 214 bytes each on average that way, against 615 with their normals
stored, in a plain format with a byte for each coordinate, deflated tile by tile. Each bent quad
shows its diagonal. It does nothing for flat tiles and even slopes, and makes the GLB about a tenth
larger, so leave it out when the game loads the GLBs.

You can also model a step or overhang by hand. Keep every border vertex on
the cell boundary and on the 1/16 m grid. Give matching sides the same name
and the same vertices, including on straight segments. A reversed sequence
also passes the build. Different materials or smooth normals can show a seam.

To lay out ground, pass a map to `catkit scene arrange` in `--arrays`. For a
flat tile called Grass with low edges and the bank above, try the following.

```json
[
  {
    "shape": "map",
    "position": [0, 0, 0],
    "legend": { "g": "Grass", "b": "Bank" },
    "rows": ["b b b .", "g g g .", "b2 b2 b2 ."]
  }
]
```

Use equal-length rows of space-separated symbols. Position is the first cell's
centre. Columns go right (+X), rows toward the front (+Z). A dot leaves a hole.
Append 1, 2 or 3 to turn a piece that many positive quarter turns around scene Y,
which is counter-clockwise from above.

- **Levels.** A raised side meets a flat tile of another map at that height, as long as one of
  the two sides has no name. Leave `yMax` of a 1 m ledge unnamed, put dots where the upper
  level goes, and lay that with a second map whose position has Y one metre higher. The same
  flat tiles then serve every level.
- **Paths and shores.** Give a side that a path crosses a name of its own, such as `path`, and the
  check finds every place where a path ends at plain grass. A beach needs three tiles: straight, a
  point where the land is one corner, and a bay where the water is.
- **Ponds.** The scene has a floor of its own at level 0 that hides what lies lower. If the deepest
  tile goes to −0.75, start the map at `[0, 0.75, 0]` and raise the water and the props with it.
  `fit` says so when the floor hides ground.

The map becomes ordinary objects. Use a following `spots` array to put lamps on
the walls. The limit is 1,000 new objects per call, including the lamps.
Read `fit` for seams, counted from row 1 and column 1 of the occupied grid.

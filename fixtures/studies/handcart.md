# Handcart: an assembly of plain parts with real gaps

A small prop built in CatKit from a brief asking for chunky wheels with dark
rims, a visible axle, a deep open bed with plank gaps, two shafts and restrained
iron corner fittings, within 900 triangles and one material: a model for
minimal props. Measured export: 640 triangles, 1,224
glTF position entries, one palette material. Bounds 2.00 × 2.58 × 1.14 m.

Every named feature is a separate simple part: gapped boxes for the floor, side
and end boards, a 12-sided disc and a 4-sided torus for each wheel and rim, an
8-sided hub and axle, two long boxes for the shafts. The gaps between boards are
real spaces, so they stay visible in the 48 px view; painting stripes on a solid
box would not. Wheels have thickness and a rim proud of the disc, so they read
from the side and from above. Color is flat per part, from the palette.

The whole creation job is short:

```python
atlas = catkit_make_palette()
def box(name, loc, dims, color):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    o = bpy.context.object; o.name = name; o.dimensions = dims
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    catkit_assign_palette(o, atlas, color, gradient=False)
    return o
for i in range(5):                          # floor planks with gaps
    box("Bed plank", (-.46 + i * .23, .05, .58), (.205, 1.18, .12), "Oak")
for x in (-.59, .59):                       # side boards
    for j in range(3):
        box("Side board", (x, .05, .72 + j * .15), (.10, 1.23, .12), "Oak")
# ... end boards the same way, then per side: a 12-sided Oak wheel disc
# (primitive_cylinder_add rotated to the X axis), an Iron torus rim just
# outside it, an Iron hub; one Iron axle across; two Oak shaft boxes; four
# thin Iron corner plates.
```

The only refinement was a source edit: the wheels sank 6 cm below the ground,
so it moved every part up by that amount and changed nothing else:

```python
for o in catkit_scene.objects:
    if o.type == "MESH":
        o.location.z += .06
```

That is the model for editing an existing prop: make the requested or observed
change in one focused refinement, then compare the new preview with the old one
to confirm nothing else moved. Use the pack's own palette names, which may differ
from Oak and Iron.

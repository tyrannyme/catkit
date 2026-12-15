# Barrel: one profiled shell, color where it only changes color

A small prop built in CatKit in two revisions, as a model for minimal props. Measured export: 196 triangles, 380 glTF position
entries, one palette material. Bounds 0.88 × 0.92 × 1.30 m, standing on Z=0.

Recognition comes from the bulged profile and two dark hoops. Both live in one
closed shell: six radius rings around ten sides, then a ring either side of
each hoop so its band has its own faces. The hoops are palette faces, not extra
objects, because at game distance they only change color, not contour. There
are no staves, nails or lid planks; the Oak ramp and flat facets carry the wood.

The first revision read as a barrel but the hoops were blurred into wide gray
zones. The one refinement added two narrow rings per hoop and reassigned only
those faces. It did not rebuild the design or add detail elsewhere.

Its whole job:

```python
import math
rings = [(0.00, .34), (.10, .39), (.17, .405), (.23, .415), (.30, .43),
         (.72, .46), (.97, .435), (1.03, .425), (1.10, .415), (1.30, .35)]
n = 10
verts = [(r * math.cos(2 * math.pi * i / n + math.pi / 10),
          r * math.sin(2 * math.pi * i / n + math.pi / 10), z)
         for z, r in rings for i in range(n)]
faces = [(j * n + i, j * n + (i + 1) % n, j * n + (i + 1) % n + n, j * n + i + n)
         for j in range(len(rings) - 1) for i in range(n)]
faces += [tuple(range(n - 1, -1, -1)), tuple((len(rings) - 1) * n + i for i in range(n))]
mesh = bpy.data.meshes.new("Barrel shell"); mesh.from_pydata(verts, [], faces); mesh.update()
obj = bpy.data.objects.new("Market Barrel", mesh); catkit_scene.collection.objects.link(obj)
atlas = catkit_make_palette()
catkit_assign_palette(obj, atlas, "Oak", axis="Z", gradient=True)
hoops = [f for j in range(len(rings) - 1) for f in range(j * n, (j + 1) * n)
         if .17 <= (rings[j][0] + rings[j + 1][0]) / 2 <= .23
         or .97 <= (rings[j][0] + rings[j + 1][0]) / 2 <= 1.03]
catkit_assign_palette(obj, atlas, "Iron", gradient=False, faces=hoops)
```

The same approach suits other turned or round props: buckets, pots, posts,
lantern bodies. Write their profile as rings, spend rings where the outline or a
color band changes, and keep the side count low enough that the facets read as
intended. Use the pack's own palette names, which may differ from Oak and Iron.

---
name: blender-generators
description: Add repeatable gears, structural beams, rounded housings, and faceted gems in a CatKit Blender model job. Use when one of these shapes serves the requested asset; avoid hand-building their common topology.
---

# Blender generators

`blender_create_model` and `blender_refine_model` expose `catkit_generators` in
their Python code. These constructors use the pinned Extra Mesh Objects 0.4.1
geometry functions. They return Blender mesh objects linked to `catkit_scene`.
The optional `location` is the shape's origin in Blender Z-up meters; add materials,
modifiers, pivots and joining details as the asset needs. Inspect the exported
GLB after each job. Generator output is geometry, not a finished visual design.

```python
gear = catkit_generators.gear(
    "Drive gear", teeth=18, radius=0.4, thickness=0.12,
    tooth_height=0.05, location=(0, 0, 1),
)
beam = catkit_generators.beam(
    "Support", profile="I", width=0.3, height=0.4,
    length=2.0, wall=0.04, location=(1, 0, 1),
)
housing = catkit_generators.rounded_box(
    "Housing", size=(0.8, 0.6, 0.5), radius=0.08,
    segments=4, location=(-1, 0, 1),
)
crystal = catkit_generators.gem(
    "Crystal", radius=0.3, table_radius=0.16,
    crown_height=0.18, pavilion_height=0.3, sides=10,
    location=(0, 1, 1),
)
```

`gear` is a solid toothed disk with its axle along Z; it has no center bore.
Its `thickness` is the full Z extent. `beam` runs along Y; profiles are `BOX`, `U`, `L`,
`I`, and `T`. `rounded_box` takes final width, depth, height as `size`.
`BOX` is a hollow rectangular tube; `wall` controls its wall thickness.
`gem` places its girdle plane at the origin, crown toward +Z and pavilion toward
-Z. Use modest side/segment counts for small objects
and more detail only when the camera or deformation needs it. Assign UVs when
using image textures; the constructors do not promise them.

The dependency is installed once by
`python scripts/install_blender_extra_mesh.py` into CatKit's own data
directory, not into Blender's profile. If missing, the helper raises an
actionable error. Do not download or enable the extension inside a model job.
These constructors only cover the named shapes; use `bpy`/bmesh or other
targeted techniques for shapes they do not cover.

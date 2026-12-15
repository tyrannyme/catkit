# Palette and profile helpers

The accompanying sheet shows Kenney's actual Fantasy Town texture. The CatKit
helper uses its own simpler layout: one 32px-wide vertical strip per named color,
64px tall, with shadow → base → highlight. Two pixels of endpoint padding and
center-of-strip U coordinates keep adjacent color regions out of normal sampling.
Very small mip levels can still blend strips; inspect the intended game view.

A 2-color atlas is 64×64; 8 colors are 256×64; 32 are 1024×64. Missing shadow or
highlight values repeat the base color. One sRGB image is packed in the Blender
source and connected to Principled Base Color through an explicit UV Map node.
Roughness starts at 0.85. This is exportable image shading, not a Blender-only
ColorRamp node. It does not encode illumination, occlusion, grain or metalness.
Metal parts may need a separate material when their surface response matters.

## Use a saved project palette

Call `project_palette` to list or save palettes. Pass the selected `paletteId` to
create/refine. `catkit_palette` is that descriptor: `{id, name, colors: [{name,
color, shadow?, highlight?}]}`. A job without paletteId has `catkit_palette=None`;
either choose a saved palette or pass a descriptor explicitly to the helper.
Saving a palette never rewrites already saved model revisions.

```python
# The named colors must exist in the selected palette.
atlas = catkit_make_palette()
body = catkit_profile_mesh("Barrel body", [(0, .35), (.5, .43), (1, .35)], segments=10)
catkit_assign_palette(body, atlas, "Oak")
# Broad hoop-like color treatment only; model raised hoops if their contour matters.
# Bottom/top caps have indices 20/21 for this particular 3-ring, 10-side mesh.
catkit_assign_palette(body, atlas, "Iron", gradient=False, faces=[20])
```

`catkit_make_palette(palette=None)` returns a dict with `material`, `image`, and
`regions` keyed by the palette's exact names. Call it once and reuse that dict for
every mesh needing the same surface response. Explicit descriptors need a name
and 2..32 uniquely named `#RRGGBB` colors, with optional endpoints. Saved project
palettes additionally have an ID managed by `project_palette`.

`catkit_assign_palette(obj, atlas, color_name, axis="Z", gradient=True, faces=None, local=False)`
assigns all polygons or the supplied integer polygon indices. It creates/reuses
a dedicated `CatKitPalette` UV layer and appends/reuses the atlas's material slot.
Other UV layers, material slots, and unselected faces are preserved. UVs sample a
point for flat color or a line for a gradient; these intentionally degenerate UVs
are suitable for a color palette, not for baking normals or painting artwork.

Gradient position follows the model's world X/Y/Z. The helper marks each face,
and after the job code finishes CatKit maps every marked face onto one ramp per
color spanning that color's world extent across the whole model. Moving, rotating,
segmenting or joining parts after assignment is therefore safe: two touching oak
beams get the same color where they meet, and a later refinement re-resolves the
ramp from the new shape. `gradient=False` gives the flat base color.

`local=True` instead fixes the ramp to the object's current local bounds, as older
revisions did. It rotates with the part and restarts on every part, so a run of
fascia segments shows a shadow-to-highlight sawtooth. Keep it for a deliberate
single-part sweep. The job report warns when palette parts ramp along their own
length instead of height, including unmarked faces from older sources; reassign
those parts with the default gradient to repair the banding.

Refinement keeps the packed image and material nodes from the selected .blend.
For recoloring the whole asset from a changed project palette, create one new
atlas and assign its named regions to the relevant parts/faces. Do not allocate
a new atlas per plank. Keep semantic object names and role decisions in the
saved script so later edits can target them without guessing polygon indices.

## Place topology at profile changes

`catkit_profile_mesh(name, rings, segments=10, cap=True)` links a flat-shaded mesh
to the active CatKit job scene. `rings` are increasing `(height, positive_radius)`
pairs in local Z-up meters. The helper makes side quads and optional n-gon caps;
GLB export triangulates them. A 3-ring, 10-side closed profile has 30 authored
vertices and 56 triangles. The count says nothing about whether its proportions
fit a barrel, vase, tree, or column; choose the profile for the subject.

Use fewer sides for small distant silhouettes and more for prominent close curves.
Do not smooth away a purposeful facet pattern or add dozens of rings where a
straight plane already describes the form. Rotate a wheel after building its
profile; an open vessel needs real inner walls and a lip, not cap=False alone.
This helper creates simple convex cross-sections, not hollow vessel topology.

Validation exercises actual exported GLB image/UV data and reopens the editable
source, including its packed gradient pixels. Still inspect the saved GLB: data
survival does not establish that the chosen colors or gradient direction look good.

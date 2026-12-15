---
name: surface-painting
description: Paint a model's textures by place on the model rather than in its UV layout - painted faces and emblems, dirt, moss, stains, wear on edges and in crevices, recolouring part of an imported or Tripo texture while keeping its shading, glossy or metallic areas, and fabric or other relief as a normal map. Use for any texture touch-up, for weathering, and for PBR channels on part of a model.
---

# Surface painting

`catkit_paint_surface(obj)` in a create or refine job maps every texel of the
object's texture to the point on the model it colours. You say where paint goes
on the model - a box, a sphere, a line, a projection from one side, the colour
already there, a part or bone, cavities, edges, up-facing surfaces, noise - and
it lands there through the mesh's own triangles. It crosses UV seams and part
boundaries without breaks, never reaches the far side of a part, and pads the
island edges when it saves. You never read or plan the UV layout.

The objects you pass say which model to paint; masks say where on it.

- **A model with its own texture** (imported, Tripo, sheet-projected): it paints
  into that image, keeping everything else. Every face showing that image is
  included, on every object, so painting one never spoils another's texels;
  faces with other materials are left alone. UVs shifted by whole tiles (as a
  repeating texture allows) paint the same texture.
- **A palette model**: painting any palette part turns the whole model into a
  single-texture model. Every palette part (and any painted before) is baked
  into one new texture and one `CatKit paint` material, so the model keeps one
  material for `maxMaterials` and the pack rule, and every part keeps its place
  on the palette's gradients. The cost: placed copies can then only tint the
  whole texture, not recolour single palette colours, and parts added later on
  the palette are a second material. Paint once the model is built, and restrict
  the paint with `s.part(...)`. Only faces on the palette (or painted before)
  are baked: faces with other materials, such as an emissive crystal face on a
  palette part, keep their material and its glow. `own=False` refuses a palette
  model instead.
- **Flat colours or tiling detail maps**: the objects you pass get one new
  texture (`size`, default 1024, at most 4096) on a `CatKitPaint` UV map, baked
  from their colours, roughness and metallic. Normal maps of
  `catkit_detail_material` are not carried over; add them back with `detail`.
- **Mirrored or overlapping UVs** (one texel on both halves): painting in place
  would mark both, so it bakes an own texture at the image's size instead and
  says where the halves overlap. `own=False` refuses with that place instead.

The report ends with the model's material count.

Paint in the same job that builds or fixes the model. Each step takes a mask and
a `label`; `save()` writes the maps and prints one line per step (texels, share
of the surface, texel density, how much of a decal landed). An unlabelled step
is named by what it does and where, such as "roughness 0.95 on moss". The
preview then adds a second image: up to six close-ups, one per step while there
is room, each from the side that sees it. A step spread over the model is shown
where it is densest, steps painting the same place share a close-up, and
`paintPanels` names each. Judge the paint there, not in the small full-model
preview.

## Masks

Masks are numpy arrays, one value from 0 to 1 per texel. Combine them with
`a * b` (and), `np.maximum(a, b)` (or) and `1 - a` (not). Blender's Python
has numpy and mathutils but not scipy.

| Mask                                   | 1 where                                                                  |
| -------------------------------------- | ------------------------------------------------------------------------ |
| `s.part("Boot", "mixamorig:LeftFoot")` | named objects, materials or vertex groups (catkit_join parts, rig bones) |
| `s.color_like("#faa4c3", within=0.12)` | the texture is near that colour, averaged over a few texels (no speckle) |
| `s.box(low, high, soft=0)`             | inside a world box, in metres                                            |
| `s.sphere(center, radius, soft=0)`     | within `radius` of a point                                               |
| `s.line(points, width)`                | along a polyline through world points; `width` may taper per point       |
| `s.facing((0, 0, 1), start, full)`     | the surface faces that direction                                         |
| `s.height(full, none)`                 | a ramp along Z: `height(0, 0.3)` is 1 at the floor, 0 from 30 cm up      |
| `s.cavity(reach)`                      | the model encloses the surface within `reach` metres (crevices)          |
| `s.edges(width, angle=30)`             | near convex edges sharper than `angle` (low-poly corners)                |
| `s.noise(scale, seed)`                 | smooth noise with features about `scale` metres across                   |
| `s.painted("label")`                   | what an earlier labelled step painted                                    |

`s.bounds` is the painted objects' world box, `s.extent(mask)` the box of what a
mask covers (one part's, for a decal's `rect`), and `s.colors()` the texture's main
colours with their shares; print them from `blender_query_model` before
painting an imported texture. Threshold a soft mask for crisp, painted-looking
shapes: `np.clip((s.noise(0.3) - 0.5) / 0.04, 0, 1)`.

## Painting steps

- `s.paint(color, mask, alpha=1)` paints a display-hex colour over the texture.
- `s.recolor(color, mask, shading=1)` changes the colour but keeps the
  texture's light and dark: painted folds, AO and dirt stay.
- `s.decal(shapes, rect, axis="-Y")` paints `catkit_paint_image` shapes
  (ellipses, strokes, polygons, x and y 0-1 across `rect`) onto the surface as
  seen from one side, or `image=` a Blender image. `rect` is (left, right,
  bottom, top) in world metres from that side, as in `catkit_project_uvs`.
  Only surface facing that side and not hidden takes paint; the report says how
  much of the artwork landed.
- `s.roughness(value, mask)` and `s.metallic(value, mask)` paint glTF
  metallic-roughness maps.
- `s.relief(depth, mask)` raises or sinks the surface by metres (seams,
  stitches, grooves) and `s.detail(kind, mask, tile)` adds a tiling pattern
  (`fabric`, `leather`, `wood`, `metal`, ...); both save as a normal map.
- `s.save()` writes everything. Call it once, at the end.

A step whose mask is empty fails the job with the model's bounds, and
`color_like` with no match lists the colours there are, so no revision is spent
on paint that landed nowhere.

## Examples

A painted face on a head modelled without a texture. The shapes are those of
the `polished-character` skill; `rect` is the head's front extent.

```python
face = catkit_paint_surface(head, size=512)
face.decal([
    {"ellipse": (0.27, 0.31, 0.075, 0.035), "color": "#f5a1ad", "alpha": 0.55, "soft": 0.05},
    {"ellipse": (0.73, 0.31, 0.075, 0.035), "color": "#f5a1ad", "alpha": 0.55, "soft": 0.05},
    *eye(0.31, 1), *eye(0.69, -1),
    {"stroke": [(0.475, 0.235), (0.5, 0.228), (0.525, 0.235)], "width": 0.007, "color": "#9a5560"},
], rect=(cx - r, cx + r, cz - r, cz + r), axis="-Y", label="face")
face.save()
```

Glossy shoes and a fabric weave on the overalls of a rigged Tripo character with
one texture: the shoes are pink like the sleeves, so the foot bones pick them.

```python
body = max((o for o in catkit_scene.objects if o.type == "MESH"), key=lambda o: len(o.data.polygons))
s = catkit_paint_surface(body)
feet = s.part("mixamorig:LeftFoot", "mixamorig:RightFoot", "mixamorig:LeftToeBase", "mixamorig:RightToeBase")
s.roughness(0.22, feet * s.color_like("#faa4c3", within=0.25), label="glossy shoes")
overalls = s.color_like("#232f4b") * s.box((-0.3, -0.3, 0.25), (0.3, 0.3, 0.62))
s.detail("fabric", overalls, tile=0.03, label="overall weave")
s.save()
```

Dirt on the same character, before its `s.save()`: in crevices, broken up,
heavier toward the floor.

```python
dirt = s.cavity(0.04) * s.noise(0.05) * (0.4 + 0.6 * s.height(0.0, 0.35))
s.paint("#4a3a2a", dirt, alpha=0.7, label="dirt")
```

Restyling a Tripo texture into the pack's colours, keeping its painted shading
and glyphs. Soft colour masks avoid the speckles of hard thresholds.

```python
s = catkit_paint_surface([o for o in catkit_scene.objects if o.type == "MESH"])
bone = s.color_like("#a89788", within=0.16, smooth=3)
slate = s.color_like("#494a4d", within=0.12, smooth=3) * (1 - bone)
s.recolor("#c9b99f", bone, label="bone")
s.recolor("#2c3650", slate, label="slate")
s.save()
```

Oil stains across the planks of a palette-coloured table, painted from above
over all the planks at once, with a little sheen. The whole table becomes one
painted texture; the `deck` mask keeps the stains on the planks.

```python
planks = [o for o in catkit_scene.objects if o.type == "MESH" and o.name.startswith("Table_deck_plank")]
s = catkit_paint_surface(planks, size=2048)
deck = s.part(*[o.name for o in planks])
(x0, y0, _), (x1, y1, _) = s.extent(deck)
s.decal([
    {"polygon": [(0.12, 0.30), (0.20, 0.18), (0.31, 0.22), (0.34, 0.38), (0.24, 0.47), (0.14, 0.42)],
     "color": "#3b2c22", "alpha": 0.75, "soft": 0.01},
], rect=(x0, x1, y0, y1), axis="+Z", mask=deck, label="oil stains")
s.roughness(0.35, s.painted("oil stains"))
s.save()
```

Moss on the ledges and seams of a palette model's stone, in crisp patches.
`facing` from 0.5 keeps it off steep sides (from 0.1, near-vertical faces count
as upward), and adding noise to how strongly moss settles under one threshold
grows patches out of the ledges and seams. Multiplying the settle mask by a
separate noise threshold scatters patches everywhere, like camouflage.

```python
import numpy as np

meshes = [o for o in catkit_scene.objects if o.type == "MESH"]
s = catkit_paint_surface(meshes, size=2048)
stone = s.color_like("#b0a695", within=0.08)
up = s.facing((0, 0, 1), 0.5, 0.85)
seams = np.clip((s.cavity(0.15) - 0.4) / 0.25, 0, 1)
grow = np.maximum(up, seams) * 0.65 + s.noise(0.5, seed=7) * 0.6
moss = stone * np.clip((grow - 0.92) / 0.015, 0, 1)
s.paint("#637342", moss, label="moss")
s.roughness(0.95, moss)
s.save()
```

This covers about 4% of a golem's surface. Lower 0.92 for more moss, raise it
for less; `noise`'s scale sets the patch size. For damp low parts, add
`s.height(0, 0.6) * (1 - s.facing((0, 0, -1), 0.2, 0.6))` to the `np.maximum`.
A second, darker step inside the first (`moss * ...`) gives a damp core.

### A palette model with modelled moss or wear

When a model already has moss, rust or wear as palette colours on cut-in
faces, move those faces back to the material under them before painting, or
the paint lands on top of the modelled patches and both show:

```python
atlas = catkit_make_palette(catkit_palette)
print(catkit_replace_palette_color(catkit_scene.objects, atlas, "Moss"))
# then catkit_paint_surface(...) as above
```

Each connected patch of that colour takes the colour most common on its border
in its object, with that colour's gradient: moss on stone becomes stone, on
bronze bronze. It returns the faces moved and the objects still on the colour:
separate moss meshes with nothing around them. Delete those, or pass
`to="Bone"` to recolour them too. Modelled moss that changes the silhouette
(tufts, hanging strands) is geometry: keep it or delete it, don't recolour it.

Chipped paint on low-poly corners: `s.edges(0.02) * s.noise(0.05)` painted with
the material underneath.

## Judging and limits

- Stains, moss, wear, markings and faces are paint, not geometry: overlapping
  decal meshes z-fight and cut-in faces add triangles and degenerate edges.
  Model only what changes the silhouette.
- Paint for the pack's style: flat, crisp patches for stylized packs; soft
  gradients and noise only where the style is painterly or realistic.
- A big texture costs time and memory: a 4096 px Tripo atlas takes about 4
  seconds to map, the first `cavity`, `noise` or `edges` about 13 (it lays out
  the cells the others reuse), each later one about 5, and saving about 18; a
  job with gloss, weave and dirt runs 35-60 seconds and peaks near 2.5 GB. Size
  new textures for the closest view: 1024 for a prop, 2048-4096 for a figure.
- The density in the report is texels per metre. Fine relief (`detail` tiles,
  stitches) needs several texels per feature; `detail` refuses a tile that
  would alias.
- Paint follows the mesh at the time of painting. Paint after the shape is
  final, and repaint in the same job if a later step reshapes it. Imported rigs
  start every job at rest with no clip active, so paint on a rigged character
  lands on its rest pose.
- Textures above 4096x4096 (16M texels) are refused: memory runs about 130
  bytes per pixel, and the shared Blender must stay up.

---
name: foliage
description: Build foliage from cutout cards - grass tufts, ferns, flowers, reeds, bushes and hedges, leafy tree crowns on solid trunks, vines, ivy, hanging moss and hair cards - as flat double-sided cards showing a painted leaf or blade atlas with cut-out alpha. Use for grass, leafy plants and crowns that should look soft, full of leaves or see-through at the edges. Faceted Kenney-like trees made of a few solid shapes belong to stylized-low-poly.
---

# Foliage from cutout cards

Games build grass, leaves, vines and hair from **cards**: flat quads showing a
painted picture whose transparent texels are cut away. A few cards with a good
atlas read as hundreds of blades or leaves for a handful of triangles. CatKit
gives every creation and refinement job four helpers for it, plus
`catkit_paint_image` for the atlas.

## Cards or solid shapes

- **Cards:** grass, ferns, flowers, reeds, ground cover, leafy bushes and hedges,
  broadleaf crowns that should look full of leaves or let light through at the
  edges, vines, ivy, hanging moss, and hair on PS1-style or realistic characters.
  A polished stylized character keeps `polished-character`'s solid hair masses.
- **Solid low poly (`stylized-low-poly`):** a pack whose style is faceted flat
  colour (Kenney-like); pines, cypresses and round stylized trees made of a few
  chunky masses; anything the style models build solid. Match the pack's style
  models: if its trees are solid, a new bush is solid too.
- **Voxel packs** stay voxels (`voxel-art`). **PS1 packs** use cards too, but
  painted on a `catkit_pixel_canvas` and cut out by `catkit_psx_material`, so
  their texels stay crisp (`ps1-style`).
- **A tree** is both: a solid trunk and branches, with a crown of card canopies.

## Budgets

Cards cost overdraw more than triangles: fewer, fuller cards beat many sparse ones.

| Piece                     | Cards                  | Triangles                     |
| ------------------------- | ---------------------- | ----------------------------- |
| Grass tuft, reeds         | 4-8                    | 8-16                          |
| Fern, flower, small plant | 5-10                   | 10-20                         |
| Bush                      | 25-60                  | 50-120                        |
| Tree crown                | 2-5 canopies of 20-50  | 100-400, plus a 100-400 trunk |
| Vine or ivy               | 4 quads between points | 8 for each stretch            |

A trunk stays in its budget only with fewer `sides` and `samples` than
`catkit_sweep`'s defaults, which make about 1,200 triangles a sweep.

One atlas per piece, or one shared by the set: 256 or 512 pixels for grass and
flowers, 512 or 1024 for a tree's leaves, 1024 at most. Keep texel density close
between pieces of a set.

## Painting the atlas

`catkit_paint_image(name, shapes, size, background=None)` paints on a transparent
canvas: only the shapes show, and their colour bleeds into the cut-away texels so
edges get no dark fringe. Coordinates run 0-1 with y up, exactly as UVs, so a
cell `(x0, y0, x1, y1)` of the painting is the UV rectangle a card shows; its
bottom edge is the card's base. Colours are the project palette's names and
tones (`"Leaf.shadow"`) or hex. Shapes are ellipses (with `angle`), tapered
strokes (`width` per point) and polygons, each with an optional `"to"` gradient
colour from its bottom to its top.

- **Shade in the paint:** dark at a clump's root and middle, light at tips and on
  the upper rim. That value range is what makes a card mass look round.
- **Chunky shapes:** a blade or leaf under about 3 texels wide vanishes in the
  distance, as mipmaps thin the alpha. Paint fewer, bigger leaves.
- **Margins:** keep shapes a few texels inside their cell; a shape cut by the
  cell's edge shows as a straight line.
- **Fill:** a leaf clump covers 50-70% of its cell. A sparse clump makes a canopy
  look like confetti.

```python
import math, random
rng = random.Random(4)
shapes = []
# Grass blades in the left cell (x 0-0.4): dark root, light tip, tapering to a point.
for i in range(8):
    x = 0.05 + 0.3 * i / 7 + rng.uniform(-0.015, 0.015)
    lean, top = rng.uniform(-0.06, 0.06), rng.uniform(0.6, 0.96)
    shapes.append({"stroke": [(x, 0.0), (x + lean * 0.4, top * 0.5), (x + lean, top)],
                   "width": [0.035, 0.022, 0.002], "color": "Leaf.shadow", "to": "Leaf.highlight"})
# A leaf clump in the middle cell (x 0.4-0.8): leaves point out from its middle,
# dark ones first so the light rim paints over them.
leaves = []
for i in range(70):
    a, r = rng.uniform(0, 2 * math.pi), math.sqrt(rng.random())
    tone = "Leaf.shadow" if r < 0.45 else ("Leaf.highlight" if math.sin(a) > 0.3 and r > 0.7 else "Leaf")
    leaves.append({"ellipse": (0.6 + 0.15 * r * math.cos(a), 0.5 + 0.38 * r * math.sin(a), 0.04, 0.02),
                   "angle": math.degrees(a) + rng.uniform(-30, 30), "color": tone})
shapes += sorted(leaves, key=lambda leaf: leaf["color"] != "Leaf.shadow")
# Ivy in the right cell (x 0.8-1): a wavy stem with leaves either side, top to bottom.
shapes.append({"stroke": [(0.9, 0.0), (0.88, 0.5), (0.91, 1.0)], "width": 0.008, "color": "Bark"})
for i in range(8):
    y, side = 0.06 + i * 0.12, 1 if i % 2 else -1
    shapes.append({"ellipse": (0.9 + side * 0.045, y + 0.03, 0.045, 0.035), "angle": side * 30,
                   "color": "Leaf.shadow", "to": "Leaf.highlight"})
atlas = catkit_paint_image("Meadow foliage", shapes, 512, background=None)
leaf = catkit_cutout_material("Meadow foliage", atlas)
blades, clump, ivy_cell = (0.0, 0.0, 0.4, 1.0), (0.4, 0.0, 0.8, 1.0), (0.8, 0.0, 1.0, 1.0)
```

A fern frond is a stroke for the rib with leaflets as small ellipses along it,
shrinking toward the tip; a flower is a stem stroke, two leaf ellipses and a head
of petal ellipses round a centre; ivy is a wavy stem down a narrow cell with
leaves alternating either side, as above.

## Building the cards

`catkit_cutout_material(name, image)` exports as glTF alpha MASK at 0.5,
double-sided and matte. Never use BLEND for cards: engines sort blended objects,
not cards, so overlapping leaves flicker and draw through each other. It refuses
an image with nothing cut out or nothing left.
Its material is named "CatKit cards: <name>", which is how the checks and the
release know its cards: build cards on it, and solid parts on other materials.

- `catkit_card_tuft(name, material, height, width, count=5, layout="fan", lean=25,
spread=None, at=(0, 0, 0), cells=None, seed=0, jitter=0.2)`: cards standing from
  one base. `"fan"` turns each card outward, leaning out, with normals over a
  dome, so a tuft shades as one soft clump: grass, ferns, plants. `"cross"` puts
  `count` full cards through the centre (2 is an X): reeds, flowers, the cheapest
  plant. `cells` is one UV rectangle or a list the cards take in turn.
- `catkit_card_canopy(name, material, center, radius, count, size, cells=None,
seed=0)`: cards through the outer shell of an ellipsoid (`radius` one number
  or x, y, z), facing outward, with the ellipsoid's normals, so a bush or crown
  shades as one mass. No card reaches below the ellipsoid: a bush whose centre
  is its Z radius above the ground stands on it.
- `catkit_card_strip(name, material, points, width, facing=(0, -1, 0), cells=None,
cell_length=None, samples=None)`: a ribbon of cards along a smooth path, front
  toward `facing`, for vines, ivy, hanging moss, reeds and hair cards.
  `cell_length` repeats the cell every that many metres instead of stretching
  it. `samples` is how many quads it bends through: four for each stretch
  between two points unless given, rounded up so every card has as many.

Each returns one object: one tuft, canopy or strip is one mass to the checks.

```python
tuft = catkit_card_tuft("Grass", leaf, height=0.32, width=0.28, count=6, cells=blades)

bush = catkit_card_canopy("Bush", leaf, center=(0, 0, 0.35), radius=(0.45, 0.45, 0.35),
                          count=36, size=0.35, cells=clump)
```

A tree: build the trunk and branches solid, then centre a canopy on each branch
end so the branch reaches into it. Two to five overlapping canopies of different
sizes read as a crown; one ball reads as a lollipop.
A canopy's ellipsoid is the crown mass a blockout would show, so block out
with canopies from the first build; solid placeholder blobs are work thrown away.

```python
atlas_wood = catkit_make_palette()
# Straight up from the ground first, so the flat base sits level on Z=0.
trunk = catkit_sweep("Trunk", [(0, 0, 0), (0, 0, 0.4), (0.03, 0, 1.2), (-0.02, 0.02, 2.2)],
                     [0.32, 0.28, 0.2, 0.12], sides=8, samples=10, caps=("flat", "round"))
left = catkit_sweep("Branch L", [(0, 0, 1.7), (-0.6, 0.1, 2.5)], [0.12, 0.05], sides=6, samples=5,
                    caps=("flat", "round"))
right = catkit_sweep("Branch R", [(0, 0, 1.9), (0.65, -0.1, 2.7)], [0.12, 0.05], sides=6, samples=5,
                     caps=("flat", "round"))
for part in (trunk, left, right):
    catkit_assign_palette(part, atlas_wood, "Bark")
for name, center, radius, count in (("Crown", (0, 0, 2.9), (1.0, 1.0, 0.75), 45),
                                    ("Crown L", (-0.65, 0.1, 2.55), (0.65, 0.65, 0.5), 28),
                                    ("Crown R", (0.7, -0.1, 2.75), (0.65, 0.65, 0.5), 28)):
    catkit_card_canopy(name, leaf, center, radius, count, size=0.6, cells=clump, seed=len(name))
```

Ivy on a wall lies a few millimetres off it, front facing out, or the two
z-fight. The ivy cell is 0.2 by 1 of the image, 1:5, so on a strip about 0.18 m
wide it repeats every 0.9 m:

```python
ivy = catkit_card_strip("Ivy", leaf, [(-0.3, -0.004, 0.06), (-0.1, -0.004, 0.7), (0.15, -0.004, 1.3)],
                        [0.18, 0.22, 0.16], facing=(0, -1, 0), cells=ivy_cell, cell_length=0.9)
```

Hair cards, for PS1-style or realistic characters, are strips from the scalp
outward in a hair atlas: a few layers of wider cards for the mass under narrower
strand cards at the edges.

## Mistakes to avoid

- **Rectangles:** a card whose cell is opaque to its edge, or a shape cut by the
  cell's border, shows its outline. Keep margins.
- **Stretched cells:** a card shows its cell at the card's shape. Keep a card's
  width to height, or a strip's width to `cell_length`, near the cell's.
- **Edge-on planes:** cross cards that all face one way vanish from the side;
  spread their turns, or use a fan.
- **Floating crowns:** a canopy that doesn't reach its branches floats, and the
  checks fail it. So does a crown stacked above a trunk with a gap.
- **Wrong scale:** grass is ankle to knee high beside a 1.8 m person, leaves a
  few centimetres to a hand's width. Check sizes before building many.
- **Ground:** tufts and bushes stand on Z=0, centred on the origin. Don't sink
  cards below the ground.
- **Coincident faces:** ivy or moss laid in a wall z-fights; lift it 3-5 mm.
- **Wind:** don't animate sway with bones or clips. Engines sway foliage in
  their own shaders and glTF has no engine-neutral way to carry it.

## What CatKit does with cards

The automatic checks count one object's cards as one mass resting on whatever
it touches, so crossing, open, double-sided planes are not defects; a canopy
off its branches still floats, and ivy in a wall still z-fights. They fail a
cutout that exports as BLEND or single-sided, or whose texture is cut away
everywhere or nowhere. Releases leave cards out of collision: a tree collides as
its trunk and a grass tuft has none. An instance colour tints a cutout material
as a whole, by its leaves' average colour.

Judge the review sheet for: a crown or clump that reads as one soft mass with a
lit top and a darker inside, no visible card outlines, leaves at the subject's
scale, and branches reaching into the crown.

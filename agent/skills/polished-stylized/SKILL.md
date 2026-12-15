---
name: polished-stylized
description: Build polished, console-quality stylized assets in the manner of big-studio 3D platformers and animated films - soft chunky forms, rounded edges, smooth curved surfaces, clean saturated colours and fine surface detail in normal maps. Use when the request names such a game or asks for smooth, soft, polished, toy-like or high-quality stylized work; use stylized-low-poly for faceted Kenney-like props.
---

# Polished stylized craft

The look is made of three things, and each needs its own work:

1. **Soft, chunky forms.** Big readable masses with exaggerated proportions and
   every edge rounded. Curved surfaces are smooth: no facets on a silhouette or
   in a highlight, even in a close-up.
2. **Surface detail in maps.** Wood grain, fabric weave, hammered metal and
   stone texture come from tiling normal maps over clean, saturated base colours.
   Geometry carries form; maps carry fine detail.
3. **Light.** Gloss, metal and rounded edges only read when they catch light.
   Roughness and metallic are design decisions, not defaults.

Faceted flat shading, unbevelled 90° edges, 8-sided cylinders and single-colour
untextured surfaces read as low poly, however good the silhouette is.

## Design for appeal

Polish can't rescue a generic design. A key that matches the first result of an
image search will look like a stock asset however smooth it is. Before
modelling, and when you prompt a concept image, design the object:

- **Exaggerate what identifies it** by a third to a half beyond reality: the
  key's bow much larger than its shaft, the mushroom's stem thick with a swollen
  foot under a deep, puffy cap, the chest's lid tall and domed.
- **Contrast shapes**: big round masses against small crisp ones, a thick body
  against a thin rim, straight bands across curved boards.
- **Give it one signature detail** that makes it this game's object, not just
  any object: a heart- or clover-shaped bow with an inset gem, a scalloped cap
  rim, a carved emblem on the lock plate, a star-shaped rivet.
- **Stack secondary forms**: a lip around a plate, a bead where shaft meets bow,
  an inset panel inside a frame. Each rounded rim catches its own highlight,
  and that layered sparkle is much of the polished platformer look.

When you generate the concept, ask for these explicitly: chunky exaggerated toy
proportions, the signature detail, stacked rounded rims, clean colour blocking
and the materials' surface detail. Then follow the concept's proportions and
details closely; measure them against the concept, not against the real object.

## Shape

- Exaggerate proportions toward chunky and friendly: thick lids, fat bands,
  oversized locks and handles, short stubby legs, big heads and eyes.
  Thin parts read as fragile; make them thicker than reality.
- Build from a few big forms, then medium forms, then small details, roughly
  in that order of size. Each level should read on its own.
- Overlapping parts sit into each other: a band wraps around a lid with real
  thickness, a cap overhangs its stem, a leg sinks into the body. No floating
  or merely touching parts.
- Round each part's silhouette with enough segments that it stays smooth in
  the closest view: 32-64 around a hero cylinder or sphere, 16-24 around a
  small peg. Count on smooth shading only for what is between silhouette edges.

## Construction recipes

Use `catkit_soften(obj, radius, segments=3)` on hard-surface parts: boxes,
planks, bands, frames, keys, coins. It adds a bevel that rounds every edge
sharper than 40° and keeps the flat faces flat with hardened normals. Choose
`radius` from the part: about 5-15% of its thinnest dimension. A 6 cm plank
wants about 6-9 mm; a 50 cm lid about 3 cm. Model the part at its final size
before softening; the modifier applies on export.

For soft, pillowy forms such as a mushroom cap, creature body, cushion or
cloud, build a simple low-resolution cage and add a Subdivision Surface
modifier (levels 2, render_levels 2) with smooth shading. The cage controls
the shape; keep it simple and evenly spaced. Add an edge loop near a border to
tighten it, or set edge crease to keep a crisp rim.

Lathe round, turned shapes with `catkit_profile_mesh(name, rings, segments=48)`
and shade them smooth; add subdivision if the profile still shows steps.

For a creature or other organic shape made of several blobs that should flow
into one surface, join the blocks, add a Remesh modifier in VOXEL mode with a
voxel size about 1/80 of the shape's height, then a Smooth or Corrective Smooth
modifier, then Decimate (COLLAPSE) to the budget. Apply them with
`catkit_apply_modifiers(obj)` before UVs, since remeshing discards UVs. Keep
separate parts (eyes, shell, legs that must stay crisp) as separate objects.

Smooth-shade every curved part: `for p in obj.data.polygons: p.use_smooth = True`.
A smooth-shaded box with no bevel looks broken; soften it instead.

## Surface detail

`catkit_detail_uvs(obj, along="Z")` gives an object box-projected UVs in metres,
so detail has the same scale everywhere. `along` is the world axis the
pattern's grain follows: the length of a plank, a brushed band's direction.
Run it after modifiers that rebuild the mesh, and before export.

`catkit_detail_material(name, color, kind, tile=None, strength=None,
roughness=None, metallic=None, seed=0)` makes a Principled material whose
detail is a tiling normal map, with a faint matching tint in the base colour.
`color` is a display hex. Kinds:

| kind      | for                                    | default tile (m) | roughness | metal |
| --------- | -------------------------------------- | ---------------- | --------- | ----- |
| `wood`    | carved or turned wood, logs            | 0.5              | 0.65      | 0     |
| `planks`  | board panels with grooves (3 per tile) | 1.0              | 0.7       | 0     |
| `fabric`  | cloth, caps, sacks, cushions           | 0.08             | 0.85      | 0     |
| `stone`   | rock, brick faces, pedestals           | 0.6              | 0.8       | 0     |
| `metal`   | polished or hammered gold, iron, brass | 0.4              | 0.25      | 1     |
| `brushed` | brushed steel bands, machined parts    | 0.25             | 0.35      | 1     |
| `leather` | straps, belts, saddles                 | 0.2              | 0.6       | 0     |
| `skin`    | creature skin, mushroom caps           | 0.3              | 0.5       | 0     |
| `fibre`   | mushroom stems, stalks, rope, straw    | 0.3              | 0.6       | 0     |
| `plastic` | toy plastic, candy, glossy paint       | 0.4              | 0.35      | 0     |

Keep the detail bold. These surfaces are painted for the player's
distance: a few broad, wavy grain lines and a knot or two per board, a weave you
can see on a cap, dimples that break a metal highlight. Realistic fine grain at
physical scale vanishes at game distance and leaves the surface reading as
plastic, so don't shrink the tile toward real-world grain size or lower
`strength` below the default to make it subtle; check that the pattern is
visible in the returned preview at its normal size. Don't replace the helper's
maps with your own finer textures.

Size `tile` so a repeat is visible but not busy at the asset's closest view:
planks so that each board is as wide as the real board you model, fabric
small enough to read as a weave. Strength above about 1 looks embossed;
lower it for subtle finishes. Use a different `seed` per material of the same
kind so repeats don't line up. Each material adds two 512 px images to the GLB,
about 0.5 MB, so share one material between parts with the same finish.

Colour: the hues come from the pack's palette. What makes them read is contrast
in value and in saturation. Give neighbouring materials clearly different
values, so the model still reads in greyscale. Let one material carry the
strongest saturation, keep the large areas calmer, and put the sharpest contrast
where the eye should land. Keep base colours clean and between near-black and
white, so game lighting still has room to shade them.

A bare metal's colour is its reflection tint: polished gold is about `#ffc356`
with metallic 1 and roughness 0.2-0.3, silver or steel about `#c8ccd2` with
roughness 0.3-0.45. Paler gold reads as beige and darker gold as copper. Dark or
painted iron is not bare metal: use metallic 0 with a dark colour, or metallic
around 0.6.

Paint shapes that are flat on the real object, such as spots, stripes or
faces, into a texture with `catkit_paint_surface` (the `surface-painting`
skill), or as separate shallow geometry; give them the same softness as the
surrounding form. Dirt, wear and moss are painted the same way, by cavity,
edge, facing and noise masks.

## Budget

Polished assets spend triangles on smooth silhouettes. As a guide, a small
collectible uses 1,000-5,000 triangles, a hero prop 4,000-15,000 and a
character 8,000-25,000. Record the budget in the brief and check the reported
count against it. Each subdivision level multiplies a part's triangles by four,
so subdivide cages, not already dense meshes, and use level 1 on small parts.
Don't decimate a smooth silhouette back into facets to save triangles; remove
hidden faces and lower subdivision on small parts instead.

## Check the result

In the returned preview and in `blender_inspect_model` views, look for:

- Facets or stepping on any curved silhouette, and polygon edges visible in
  highlights. Add segments or subdivision where they show.
- Hard, unrounded edges. Every edge the camera sees should catch a highlight.
- Surfaces without detail that the brief's materials call for: wood needs
  grain, fabric a weave, metal a sheen.
- Parts that float or only touch where they should sit into each other.
- Colours that read muddy or too similar to their neighbours.

Fix what you find before marking the model ready.

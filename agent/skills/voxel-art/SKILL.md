---
name: voxel-art
description: Build voxel models, MagicaVoxel-style props, characters and tiles made of cubes on one grid, with catkit_voxels in Blender jobs. Use when the request says voxel, MagicaVoxel, Minecraft-like, Crossy Road-like or blocky cube art, or when refining an imported .vox model.
---

# Voxel art

A voxel model is drawn, not sculpted: every cube is a pixel of a 3D sprite. The
look comes from four things.

1. **One voxel size across the pack.** Pick it once, from the camera and the
   smallest detail that must read: 1/16 m suits props and chibi characters
   (16–32 voxels tall), 1/8 m buildings and terrain tiles seen from afar. Save it
   in the pack style notes and declare it on every model as `acceptance.voxelSize`.
   Never scale a voxel model or mix sizes: a part at 1/32 in a 1/16 pack reads as
   a different game, and the checks fail it.
2. **Silhouette at that resolution.** Design the outline per voxel: a 2-voxel
   neck, a 1-voxel gap between arm and body, steps on a curve placed by hand
   where the automatic circle looks lumpy. Exaggerate what identifies the object;
   anything under a voxel wide does not exist.
3. **A small palette with ramps.** 8–24 colours per model, shared across the
   pack. Each material gets 2–4 tones: a shadow colour under overhangs and on
   bottom rows, a base, a highlight on top edges. Use the project palette's
   `Name.shadow` and `Name.highlight` tones. Colour shading is part of the
   design; flat single-colour masses read as untextured.
4. **No smoothing.** No bevels, `catkit_soften`, subdivision or remeshing:
   cubes stay cubes. Shape comes from the grid, not from geometry tricks.

Avoid noise: random speckles of single voxels in a different colour read as
dirt at game distance. Place accents deliberately (a rivet, a stud row, an eye)
and keep them clustered and symmetric when the subject is.

## Building

`catkit_voxels(size)` returns a grid in voxel units: voxel (x, y, z) is the cube
from (x, y, z) to (x+1, y+1, z+1); Z is up and the front faces -Y. Colours are
project palette names (pass `paletteId`), their tones, or `"#rrggbb"`; `None`
erases. Methods chain.

```python
v = catkit_voxels(1 / 16)
v.box((0, 0, 0), (11, 7, 1), "Oak.shadow")          # corners included
v.box((1, 1, 2), (10, 6, 6), "Oak")
v.box((1, 1, 7), (10, 6, 7), "Oak.highlight")      # lit top row
v.cylinder((6, 4, 8), 3, 4, "Leaf", top_radius=0)  # cone along +Z from a base centre
v.ellipsoid((6, 4, 14), (4, 3, 3), "Leaf")         # centres inside are filled
v.box((5, 0, 2), (6, 0, 4), None)                  # carve a doorway
v.layers([                                          # text slices, bottom first, seen from above
    """
    .RR.
    RWWR
    .RR.
    """,
], {"R": "Brick", "W": "#ffffff"}, origin=(4, 2, 8))  # last row lands on y=2, the front
v.mirror("X", at=6)                                 # copy across x = 6; at=6.5 keeps column 6
v.paint(lambda x, y, z, c: "#3a2a1a" if z == 0 else c)  # recolour: shading by rule
obj = v.build("Chest")                              # one merged mesh, base on Z=0
```

- `build(name, origin="bottom")` centres X/Y and stands the base on Z=0;
  `origin="grid"` keeps voxel (0, 0, 0) at the world origin, for modular tiles
  that must snap to each other. Building a name that exists replaces it.
- The mesh keeps only outside faces and merges same-colour faces, so a solid
  block costs 12 triangles and the triangle count reflects colour detail. All
  voxel meshes in a job share one material and palette strip (up to 255
  colours), so a model is one material. With `paletteId`, models on that palette
  share one identical strip, which a release ships once; keep to palette colours.
- `v.count`, `v.bounds` and `v.colors` measure the grid; print them.
- Build parts that animate separately (a head, an arm, a lid) as separate grids
  and objects, so jointed-animation can rig them. Parts of one rigid model
  belong in one grid.
- For a set or family, put the grid-drawing functions in a `pack_module` and keep
  each model's script to a few lines, as with any CatKit set.

## Voxelizing

`v.voxelize(obj, color=None, solid=True)` fills the voxels a Blender mesh covers,
at its world position divided by the voxel size, and deletes the mesh. Use it for
shapes the grid helpers lack (a torus, a swept tail, a lathe profile): model the
shape in metres, voxelize it, then fix the stair-steps by hand with `box`/`set`.
`solid=False` keeps only the shell; thin parts fall back to it on their own.
Without `color`, the mesh's plain material colour is used.

## Refining

- A model built with `catkit_voxels` keeps its grid: in a refinement on the saved
  scene, `v = catkit_voxels_from(catkit_scene.objects["Chest"])`, edit, then
  `v.build("Chest")`. Prefer `edits` to the original script when the change is a
  line or two.
- An imported `.vox` revision has its file at `catkit_source_vox`:
  `v = catkit_read_vox(catkit_source_vox, 1 / 16)`, then delete the imported mesh
  objects and `v.build(...)`. `catkit_read_vox(path, size)` also reads any .vox
  the job can see.
- Each voxel revision saves a MagicaVoxel `.vox` beside its GLB; releases ship it
  in `VOX/`, so buyers can edit the models in MagicaVoxel.

## Judging the result

Review the front and three-quarter views at the size the game shows them; with the game's camera
saved as the pack's world, every build comes with that picture.
Check: the silhouette reads in the thumbnail; no part uses another voxel size;
shading ramps light from above consistently across the pack; symmetric
subjects are symmetric; no single stray voxels; nothing floats (voxels touching
only at an edge or corner are not attached). The wireframe shows where colour
detail costs triangles.

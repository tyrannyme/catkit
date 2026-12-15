# Modeling helpers and styles

## Optional Blender generators

Install the pinned Extra Mesh Objects source once, from the repository root:

```sh
python3 scripts/install_blender_extra_mesh.py
```

The installer verifies the official 0.4.1 archive's SHA-256 and retains its
upstream license. It stores the dependency under
`$XDG_DATA_HOME/CatKit/blender-addons` (default `~/.local/share/CatKit/blender-addons`),
outside Blender's add-on profile. `CATKIT_BLENDER_ADDONS_DIR` overrides that parent
directory for both setup and jobs. Model jobs never download dependencies or
enable add-ons.

The `blender-generators` skill teaches the agent to use `catkit_generators.gear`,
`.beam`, `.rounded_box` and `.gem` inside creation/refinement scripts. These
return editable meshes in the job scene, with checked parameters and documented
dimensions and axes. Gears are solid disks without a bore; beam profiles include
hollow rectangular tubes. They supply construction geometry, not automatic art
direction, materials, UVs or complete assets. Other Extra Mesh operators are not
exposed by this adapter. Missing installation produces a setup message; regular
Blender modeling still works without it.

## Polished surfaces

For smooth, console-quality stylized work, the `polished-stylized` skill and
four helpers in every creation and refinement job replace the faceted low-poly
look:

- `catkit_soften(obj, radius)` rounds every edge sharper than 40° with a live
  bevel and hardened normals. The radius is in metres under any uniform or
  mirrored scale. A non-uniform own scale is moved into the mesh first, which is
  refused under existing modifiers; non-uniform scale or shear inherited from
  parents is refused.
- `catkit_detail_uvs(obj, along="Z")` box-projects UVs in world metres into a
  `CatKitDetail` layer, so detail has one scale across parts; `along` sets the
  grain direction.
- `catkit_detail_material(name, color, kind)` makes a Principled material with
  a tiling normal map and a faintly tinted colour map for wood, planks, fabric,
  stone, metal, brushed metal, leather, skin, fibre or plastic. The maps are
  generated in Blender from filtered noise, so they tile by construction and
  need no downloads. The tile size exports as `KHR_texture_transform`.
- `catkit_apply_modifiers(obj)` bakes a modifier stack into the mesh, for
  example after a voxel remesh, without editor context.
- `catkit_sweep(name, points, width, thickness)` sweeps a smooth tube or flat
  ribbon through a few points, tapering along the way, for limbs, tails,
  straps, glasses frames and loops. It makes about 2 × `sides` × `samples` triangles.
- `catkit_center()` moves the finished model so that its footprint is centred on the origin
  and its base stands on Z = 0.
- `catkit_hair(name, center, radius, length)` builds layered stylized hair
  around a head: a scalp cap, a back volume, two layers of wavy chunks from the
  crown, locks framing the face and pointed bangs, with parameters for wave,
  flare, bang length and parting.
- `catkit_paint_image(name, shapes)` paints ellipses, tapered strokes and
  polygons into an image, for painted faces, emblems and tattoos, and
  `catkit_project_uvs(obj, rect, axis)` places such an image on a part from
  one side; faces turned away from that side take the image's edge colour, so
  a face never repeats on the back of the head. Each shape is computed only in its own
  box of pixels, so hundreds of small ones cost little.

The `polished-character` skill builds characters from a reference sheet with
these: proportions in head heights, a face painted with `catkit_paint_surface`,
hair from `catkit_hair`, and outfits and accessories from sweeps.

The playground lights models with an environment map made from its sky and
ground fill colours, so metal and gloss have something to reflect. Matte
surfaces are as bright as under a plain hemisphere fill. Blender review
renders keep their grey backdrop, but reflections see a soft sky over a darker
ground. They use the Standard view transform and light mostly from that sky, so
lit faces show their palette colour at about 90% brightness. AgX with brighter lamps
renders a neon `#39ff9c` as pastel `#9bcfac`, which a reviewer reports as the wrong
colour.

## Surface painting

`catkit_paint_surface(obj)` paints a model by place on it rather than in its UV
layout; the `surface-painting` skill teaches it. It maps every texel of the
object's texture to the point it colours (world position, normal, part) by
rasterizing the evaluated triangles, then paints through masks over those
points: named objects, materials or vertex groups (a rig's foot bones pick the
shoes), the colour already there, world boxes, spheres and polylines, facing,
height, cavities (ray-cast ambient occlusion), convex edges and world-space
noise. `decal(shapes, rect, axis)` paints `catkit_paint_image` shapes as seen
from one side, only on unoccluded surface facing it. `paint` and `recolor` (which
keeps the texture's light and dark) change colour; `roughness`, `metallic`,
`relief` and `detail` (a `catkit_detail_material` pattern laid in world space)
save as glTF metallic-roughness and tangent-space normal maps. A model whose base
colour is one image laid out once is painted in that image, together with every
object showing it. Painting a palette model bakes all its palette parts into one
`CatKit paint` texture and material, so it keeps one material and one gradient
over the model but gives up per-colour instance tints: the material rule, colour
slots and reviewer say so. Flat colours and models with mirrored or overlapping
UVs get one new texture on a `CatKitPaint` UV map, unwrapped by facing and packed
at one density, baked from the current colours. Textures above 4096×4096 are
refused.
Because paint is placed in 3D it crosses UV seams and part boundaries, and
`save()` pads island edges where it changed. Empty masks and colours that are
not there fail the job with the model's bounds or its main colours. `save()`
prints what each step covered, naming many parts by a count and the largest few
and an unlabelled step by what it does ("roughness 0.95 on moss"). The creation
or refinement preview adds an image of up to six close-ups, one per step while
there is room: a step spread over the model is shown where it is densest (found
by clustering a sample of its texels), a step at a place already shown takes its
next densest place or shares that close-up, and each camera looks from the side
and distance that see most of the place. Before painting a palette model whose
moss or wear was modelled as palette colours,
`catkit_replace_palette_color(objects, atlas, "Moss")` returns each patch to the
colour bordering it, so the paint doesn't land on top of it.

## Voxel models

The `voxel-art` skill builds MagicaVoxel-style models from cubes on one grid.
Every creation and refinement job has `catkit_voxels(size)`, a sparse grid in
voxel units with `box`, `ellipsoid`, `cylinder` (and cones), `layers` (slices
drawn as text, seen from above), `mirror`, `move`, `paint` (recolour by rule) and
`voxelize(obj)`, which fills the voxels a Blender mesh covers. Colours are project
palette names, their `.shadow`/`.highlight` tones, or hex. `build(name)` turns a
grid into one watertight mesh: only faces that border empty space, with touching
faces of one colour merged, so a solid block is 12 triangles. Every voxel mesh in a
job shares one material whose 256×1 palette strip exports with nearest filtering,
as MagicaVoxel's own exports do. The strip starts with the project palette's colours
and tones in order, so models on one palette share an identical strip and a release
ships it once. A built object keeps its grid, so a refinement
can call `catkit_voxels_from(obj)`, edit and build it again.

Voxel revisions also save a MagicaVoxel `.vox` of their grids, which releases
ship in `VOX/`. `.vox` files import like FBX: drop one on CatKit or use **Import
GLB, FBX or VOX…**. Headless Blender meshes it at 1/16 m per voxel and keeps the
file, which refinements read through `catkit_read_vox(catkit_source_vox, size)`.
The reader follows MagicaVoxel's scene graph (translations, rotations, hidden
nodes) and its built-in palette.

A model that declares `acceptance.voxelSize` is checked as voxel art: every face
must be axis-aligned and every vertex on that grid, which catches parts built at
another voxel size.

## PS1-style surfaces

The `ps1-style` skill builds PlayStation 1-era looks, as today's PS1-style horror
games use them: coarse geometry carried by small, point-sampled textures with
detail, wear and light painted in. Every creation and refinement job has
`catkit_pixel_canvas(width)`, a 16 to 256 pixel canvas with its origin at the top
left, as in a pixel art editor. It paints rectangles, lines, ellipses, pixel art
written as text, a 3×5 pixel font for labels and displays, painted bevels,
mottling, grime that gathers toward the floor, gradients and 1-bit cutouts.
`texture(name, colors)` reduces it to a 16 to 256 colour palette with ordered
dithering. `catkit_psx_material` samples it with nearest filtering, matte with no
specular, and exports holes as alpha MASK; it can also multiply by baked vertex
light or export unlit. `catkit_psx_uvs` box-projects UVs at one texel density,
snapped to whole texels, and `catkit_psx_fit_uvs` fits faces to one block of an
atlas, printing a warning when the block's shape differs from theirs.
`catkit_psx_shade` bakes sun, ambient and occlusion into vertex colours.

When the brief or request names the PS1, PSX or PlayStation, the reviewer judges
the model as PS1 art. It is told each colour texture's size and whether it is
point-sampled, and treats crisp texels, dithered bands and faceting as the style.

## Foliage cards

The `foliage` skill builds grass, ferns, flowers, reeds, bushes, leafy tree crowns,
vines, ivy and hair the way games do: from flat cards showing a painted atlas whose
transparent texels are cut away. It says when cards are right and when solid low
poly is (faceted Kenney-like trees stay with `stylized-low-poly`), how many cards
and how big a texture each kind of piece gets, and how a tree combines a solid trunk
and branches with a crown of card canopies. Every creation and refinement job has:

- `catkit_paint_image(name, shapes, size, background=None)`, which paints the atlas
  on a transparent canvas, in project palette colour names and their tones. The
  colour at a shape's edge is carried into the cut-away texels, so filtering leaves
  no dark fringe.
- `catkit_cutout_material(name, image)`: the atlas cut out at 0.5 (glTF alpha MASK,
  never BLEND, which engines sort per object), double-sided and matte. It refuses an
  image with nothing cut out or nothing left. Its material is named `CatKit cards:
<name>`, and that name is how the checks, collision fitting and the material rule
  know cards: a PS1 atlas with a hole and a face patch cut out too, on solid pieces
  that are checked and collide as any other.
- `catkit_card_tuft`: cards from one base, fanned out with normals over a dome so a
  tuft shades as one clump, or crossed through the centre for the cheapest plant.
- `catkit_card_canopy`: cards through the outer shell of an ellipsoid, facing out,
  with the ellipsoid's normals, so a bush or crown shades as one soft mass instead of
  a pile of planes. No card reaches below the ellipsoid, so a bush stands on Z=0.
- `catkit_card_strip`: a ribbon of cards along a smooth path, for vines, ivy and
  hair cards, repeating its cell along the length.

Each card has its own four vertices and faces outward, as a double-sided material
shows a card's back with its normal reversed. A tuft, canopy or strip is one object,
and the automatic checks treat one object's cards as one mass: crossing, open,
double-sided planes are not floating parts, gaps or rims, while a canopy that misses
its branches still floats and ivy laid in a wall still z-fights. They fail a cutout
material that exports as BLEND or single-sided, or whose texture shows everything or
nothing. Releases leave cards out of [collision](releases.md#collision), and an
[instance colour](interface.md#instance-colours) tints a cutout by its leaves' average.

Wind and sway are not authored: engines sway foliage in their own shaders, and glTF
has no engine-neutral way to carry it, so the skill tells the agent not to fake it
with bones or clips. Terrain and scattering are not part of this.

## Pack modules

A pack looks like a small codebase to the agent. Sets, kits and variants (a chess
set's colourways, a market's stalls, a modular wall kit) share one **pack module**,
Blender Python stored with the pack, and each model's script stays a few lines:

```python
from chess_pieces import build_piece
build_piece("knight", color="Ivory")
```

`pack_module` creates a module from `code`, changes it with the same exact
`oldText`/`newText` `edits` as model scripts, or removes it. Every version is an
immutable file, `modules/<name>/<version>.py`, named by a hash of its text, and
the pack records the current one. In a Blender job, `import` finds the pack's
current modules, which get the globals model scripts get (`bpy`, `catkit_scene`,
the `catkit_*` helpers) and may import each other. They are imported fresh in
every job and removed afterwards, since Blender's Python outlives a job. A name
Python or Blender already uses is reported in the job's warnings rather than
loaded. Errors name the script and module lines that raised them.

Each revision records the module versions its script imported, so it can be
reproduced, and backups carry every version. Saving a module rebuilds nothing:
`pack_module` and the `pack_context` index list the models whose selected revision
imports it, outdated ones first (the first 20, or 8 in the index, with counts;
`pack_context` with `module` lists them all). A model built with an older version
is marked `outdated`, or `appended` when the current version only adds new
top-level code after the whole of that one: the old text ends in a newline and is
kept, the first added code line starts at column 0 (an indented one would extend
the last function) and isn't `else`, `elif`, `except` or `finally`, and no added
`def`, `class` or `NAME =` at column 0 redefines a name the old text defines. Such
a model's script calls the same code unless the added code changes state on
import, so the agent checks whether it needs rerunning.
`blender_refine_model` with `edits: []` reruns a model's script unchanged on the
current versions. A pack keeps up to 256 modules of up to 40,000 characters. A job
carries only the modules its code names and the ones those name in turn (any word
matching a module's name counts), so it stays well inside the Blender server's 8 MB
command limit; a module imported by a name built at run time isn't sent.
`pack_context` with `module` returns one module's whole text. Releases contain no
scripts, so modules and the `catkit_*` helpers never ship.

## Named spots

[Kit spots](../guide/kits.md#named-spots) are Empty nodes. In jointed models they stay
children of their part while its joint moves it. The model checks read the GLB at rest,
flag repeated or malformed socket names, transformed parents outside a hinge, scale and
mirroring, and note spots more than half a model span outside its bounds. The release
manifest lists each piece's spots in model space, in metres and XYZW quaternions.
The FBX exporter turns each Empty's local axes into the same frame. Check pack compares
the imported GLB and FBX mounts in Godot within 2 mm and half a degree.

## Ground tiles

[Ground tiles](../guide/kits.md#ground-tiles) use `acceptance.edges` and a square
X/Y grid. The pivot sits at the cell centre at level zero. The Blender helper
`catkit_tile` makes an ordinary mesh from corner heights and one material per quad.
Hand-built steps can have vertical faces. Each build checks border positions and
1/16 m alignment, then compares sides with the same name on the selected versions
in the pack, allowing reversal. Extra vertices can cause cracks even on a straight
side. Different edge materials or smooth normals give a note.

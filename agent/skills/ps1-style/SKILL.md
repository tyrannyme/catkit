---
name: ps1-style
description: Build PS1-style (PSX, PlayStation 1, "retro 3D", Haunted PS1, Puppet Combo-like survival horror) props, characters and environments - coarse geometry carried by small point-sampled textures with painted detail, light and wear, few colours with dithering, and hard cutouts. Use when the request names the PS1, PSX, PlayStation 1 or a PS1-era game, or asks for a retro low-res textured 3D look.
---

# PS1 style

PS1-style is a texture style before it is a polygon count. Plain low poly with
flat colours reads as Kenney or N64-era, not PS1. What the eye recognises:

1. **Small, crisp textures.** 64×64 or 128×128 per prop, 256×256 at most (one
   texture page). Every texel is visible and sharp: point sampling, never
   filtering. Keep similar texel density across adjoining surfaces.
2. **Detail painted, not modelled.** Bevels, seams, rivets, buttons, labels,
   stains, faces, fingers and lighting live in the texture. Geometry only gives
   the silhouette: a pump is a box with a painted display, not a modelled one.
3. **Few colours, dithered.** 16–32 colours per texture (a 4- or 8-bit palette).
   Shading steps through bands broken by a 4×4 dither, never a smooth gradient.
4. **Coarse, faceted geometry.** 6–8 sides on a cylinder, no bevels, no
   subdivision, no smooth shading over large faces. Props 50–400 triangles, a hero
   prop up to ~800, a character 300–1,000.
5. **Hard cutouts.** Grilles, fences, lace, hair strands, leaves and holes are
   transparent pixels (1-bit alpha) on flat cards, not modelled holes.
6. **Light baked in.** Painted shading plus vertex colours: darker under
   overhangs and toward the floor. No specular sheen, normal or roughness maps.

Affine warping, vertex jitter, fog and low resolution belong to the game's
shader, not the asset; don't fake them in geometry.

For horror, sell age with grime: dirt gathering at the bottom and in corners,
rust and stains, chipped paint at edges, faded labels. Keep it legible: dark,
desaturated colours with a few saturated accents (a red display, a sickly green).

## Painting textures

`catkit_pixel_canvas(width, height=None, background)` is a small image painted
pixel by pixel. (0, 0) is the top-left pixel; x runs right, y down. Paint at the
final size, then `texture(name, colors=32)` reduces the palette with ordered
dithering and returns the image.

```python
c = catkit_pixel_canvas(128, background="#6b6f5c")      # 128x128, a faded green
c.noise(.10, scale=2, seed=1)                            # mottled paint
c.rect(16, 12, 96, 30, "#1a1a14", outline="#3c3c30")     # display window
c.text(16, 20, "$1.09", "#d83a2a", scale=2, width=96, align="center")  # 3x5 font, doubled, fits its block
c.bevel(0, 0, 128, 128, light="#8e937a", dark="#3d4034")  # painted edge, lit top-left
c.pixels('''
    .rr.
    rwwr
    .rr.
''', {"r": "#b02a20", "w": "#f0e8d0"}, at=(60, 60))      # pixel art
c.gradient(0, 96, 128, 32, "#6b6f5c", "#3a3a2c")          # darker toward the floor
c.grime(x=0, y=80, h=48, amount=.7, seed=4)               # dirt at the bottom and edges
c.cut(40, 100, 4, 20)                                     # 1-bit hole (cutout)
image = c.texture("Pump body", colors=24)
```

Other strokes: `line`, `ellipse`, `noise(color=..., amount=...)` for stains and
rust. `c.uv_rect(x, y, w, h)` gives a block's UV rectangle.

Labels are the most visible detail and the easiest to break. Give every label a
block, measure with `c.text_size(words, scale)`, and write it with `width=` so
it fails instead of running past its block (add `height=` for short panels);
use "\n" for two lines rather than two calls. Give a display's label and its
digits separate blocks with a pixel between them: text refuses to cover text. Letters are locked once written: grime, noise, icons and
dithering painted later go around them, so wear the label freely, but leave room
for an icon beside the words rather than on them. Use real words and numbers a
player would expect, short enough to read at 1× scale.

## Materials and UVs

```python
mat = catkit_psx_material("Pump", image)                   # point-sampled, matte, cutout if it has holes
for part in (body, hose, base, display):
    part.data.materials.append(mat)
    catkit_psx_uvs(part, image, texels_per_meter=64)       # tiles at one texel density
# The display is its own thin panel, 0.48 x 0.15 m like its 96 x 30 block.
catkit_psx_fit_uvs(display, c.uv_rect(16, 12, 96, 30), axis="-Y")
catkit_psx_shade([body, hose, base, display])               # bake light into vertex colours
```

- `catkit_psx_uvs(obj, image, texels_per_meter)` box-projects every face at one
  density, snapped to whole texels, so tiling textures (planks, concrete, metal,
  fabric) repeat at a consistent pixel size. Use one density for the whole
  model: 64 texels per metre for props, 32 for large environment pieces, 128 for
  small handheld items.
- `catkit_psx_fit_uvs(obj, rect, axis, faces)` stretches chosen faces over one
  block of the texture: a label, a face, a screen. Paint one 128 or 256 atlas
  with the tiling surface in one area and the unique details in blocks, and
  give each block the shape of the faces it covers (it prints a warning when
  they differ). Keep tiled areas clear of the blocks' contents, or tile a
  separate small texture.
- `catkit_psx_material(name, image, cutout=None, vertex_colors=False, unlit=False)`.
  `vertex_colors=True` multiplies by `catkit_psx_shade`'s baked light: shade
  every object that uses such a material. `unlit=True` exports unlit, for assets
  whose painted and baked light should be all the light; it cannot cut out.
- Several small textures (one per material) are fine; keep each ≤256 and every
  one at the same texel density.

## Characters

Budget from the closest gameplay shot. A distant figure can use a 32×32 or
64×64 portrait. For a face across a counter, try a larger region such as
160×160 on a 256×256 page. Group texels for broad shadows while keeping the
eyelids, mouth corners and hairline distinct. Test the stare at game size.
Give cloth, skin, hair and the main handheld prop different painted marks.

Spend triangles on the profile, the hair mass, the bend of an elbow and the
shape of the grip. Paint seams, lapels and badges onto fitted surfaces. Carry
strand colour over the crown. Use separate rigid segments for jointed animation
and continuous bends for a skinned rig. Check for holes and flicker in motion.

## Judging the result

Look at the review sheet at thumbnail size: the silhouette and the main painted
shapes must still read, as at 320×240. Check that every texture is point-sampled
(crisp pixels in close-ups), that texel size matches between parts, that detail
is in the texture rather than geometry, that dithered bands replace smooth
gradients, and that the triangle count suits the role. Failing signs: blurry or
smooth textures, plain untextured colour, modern bevels or sheen, 1K textures,
and a model that looks like Kenney low poly with a filter.

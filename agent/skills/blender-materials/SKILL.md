---
name: blender-materials
description: Change CatKit surface appearance with materials that survive GLB export, including palette, roughness, metal, glass and emission. Use blender-uv-texturing for fitting image textures or baking.
---

# Blender materials

Judge the material in the exported asset under useful lighting. A successful
Cycles render does not prove the same node graph will work in CatKit's playground.

## Choose the surface model

Read the pack's palette and finish decisions, and inspect relevant references.
Prefer a small shared material vocabulary across a family. Distinguish geometry
problems from shading problems before changing either.

Use Principled BSDF as the default portable material with explicit base color,
roughness and metallic values. Pure bare metals normally use metallic 1;
dielectrics such as paint, wood and plastic normally use 0. Mixed coverage and
filtered transition pixels can legitimately use intermediate values. Metallic is
not a general-purpose shininess control; use roughness for the surface finish.

Preserve requested surface structure: brushed metal needs directional detail,
not just a metal color and roughness constant. Use exportable maps for the brush
pattern or state an intentional approximation if the target cannot reproduce it.

Color literals assigned through Blender's data API are scene-linear. Convert
display/sRGB palette values when necessary, rather than copying hex components
directly into shader inputs. Image base color and emissive textures use sRGB;
roughness, metallic, normal and occlusion data use Non-Color.

## Keep the GLB representable

- Recognized image textures and constants on Principled inputs are the simplest
  export path. Inspect the exported result after any more complex node setup.
- Noise, generated coordinates, arbitrary shader mixing and Cycles-specific
  effects do not automatically become runtime textures. Bake supported channels
  to UV-mapped images or use a simpler material that achieves the requested look.
- Subsurface, glass, transmission, volume, coat and sheen may need glTF extensions
  and target-renderer support. Verify the intended effect in the exported model;
  choose a compatible approximation when the runtime cannot reproduce it.
- For glowing details, use Principled emission inputs and check export support.
  Emission color does not guarantee bloom or scene illumination in the playground.
- Do not use extreme lights or exposure to conceal an incorrect palette or
  material. Compare the family under consistent lighting.

Finish that varies over one textured surface - glossy shoes on a matte
character, a metal trim painted on a prop, a fabric weave on one garment - is a
map, not a second material: paint it with `catkit_paint_surface`'s
`roughness`, `metallic` and `detail` (the `surface-painting` skill).

## Make a focused revision

Use `blender_refine_model` for an existing model, or include materials in
`blender_create_model` for a new model. Follow the modeling skill's scene scope.
Identify actual objects and material slots. Reuse compatible materials; replace
the intended slot instead of repeatedly appending unused materials. Do not alter
a shared material unless all of its users in the asset should change.

Query node socket names when the installed Blender version differs from a recipe.
Fail visibly when a required input is missing rather than silently skipping it.
For alpha, inspect supported material properties and choose the intended cutout
or blended behavior; avoid hardcoding a removed `blend_method` API.

## Review

Use `blender_inspect_model` after export. Check finish, palette, material
boundaries, backfaces, transparency and whether small accents still read at the
intended scale. If Blender and the GLB differ, investigate unsupported nodes,
color spaces and exported extensions before tuning the source to compensate.
Report any approximation or unverified runtime effect.

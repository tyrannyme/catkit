---
name: blender-uv-texturing
description: Fit supplied textures or atlases to CatKit meshes, repair stretching and seams, and prepare UVs and baked maps for GLB. Not needed for plain constant-color materials.
---

# Blender UV texturing

Make the texture fit the geometry and survive export. An image shown in Blender's
UV editor is not evidence that the GLB contains a working textured material.

## Audit the islands on the exported mesh

Trace each visible surface back to its swatch, including cap faces, backs,
thin edges and undersides. Give a coat back plain cloth, a ticket back paper
and a box lid cardboard. Keep button rows, ties and labels on the intended
side. Reserve separate swatches for unrelated details that may change colour.

On odd-sided tubes, normalize each half by its own edge count. Keep every
corner inside the intended island with a gutter for the target sampler.
Unwrap by physical distance where ring spacing varies. Compare texel sizes
across the crown and fringe, torso and sleeves, waist and hem.

For a portrait, start the forehead with skin values and paint each brow once.
Copying a flipped strip from the eye area can duplicate brows or hair pixels.
Inspect the atlas enlarged alongside front and oblique views under game light.

## Paint by place before planning UVs

To paint on a model - a face, an emblem, stains, wear, moss, a touch-up or a
recolour of an imported texture, gloss or relief on one area - use
`catkit_paint_surface` (the `surface-painting` skill). It finds each texel's
point on the model, so paint is placed in world space, crosses seams and is
padded on save; flat-coloured and palette parts get a texture of their own.
The rest of this skill is for fitting supplied images, tiling maps and bakes.

## Establish what the image means

Read the pack, inspect the reference image, and distinguish among a concept,
atlas, tileable material, decal, normal map and scalar data map. A concept image
does not become a clean albedo map merely because it depicts the right subject.
Pass the needed stored image IDs in `referenceIds` on create/refine. In that job,
load the image with `bpy.data.images.load(catkit_references[reference_id])`.
These temporary paths exist only during the call; do not invent paths from IDs
or expect a vision-tool call to have loaded an image into Blender. The exporter
embeds textures and the source save packs images before temporary files disappear.

When the user wants authored artwork on a model, a generated image can supply
that artwork: use `generate_reference_image`, inspect its pixels, and pass the
returned ID through `referenceIds` into the Blender job. Prompt for a surface
image, decal, or atlas with the needed orientation and regions, rather than a
beauty render whose perspective cannot wrap the mesh. Plan UVs around the actual
image and check the exported GLB from the front and sides. Image generation has
an external cost and its own approval gate; plain color materials do not need it.

Choose coverage deliberately:

- An atlas needs per-part UV regions, intentional orientation and padding.
- A repeated surface needs UV tiling or baked coordinates that the runtime can
  reproduce. Blender generated/object coordinates alone are not a portable UV map.
- Front projection is useful for a matching front view, but gives poor coverage
  to sidewalls and the back. Give those surfaces intentional UVs and materials.
- Decals need alpha, suitable depth separation and verified runtime transparency.

## Stylized surfaces without external artwork

When image generation is unnecessary, author a small reusable image palette or
painted material tile in Blender and map it deliberately. Broad wood grain,
edge wear and restrained cloth variation should read at the final camera size;
fine random noise usually makes stylized assets look dirty. Keep color variation
subordinate to silhouette and large lighting planes. Use a coherent small set of
maps across the pack instead of a unique large image per plank.

Generated Blender images must contain real pixels and be packed/saved. Connect
them through UVs to Principled Base Color; a Noise Texture node connected to a
shader does not export as a painted image. Save procedural work in the editable
source, but bake or author image pixels for the GLB. Avoid baking scene lighting
into albedo: the same asset should work in a cool morning and a neutral catalog.

## Author and connect

Author UVs and materials in `blender_create_model` for a first revision; use
`blender_refine_model` `edits` to its script for subsequent changes, so preserve
or adjust existing UVs and image nodes instead of replacing the full material
graph unnecessarily. Work within the current job scene.
Identify the UV layer used by each texture explicitly when the mesh has several.
Unwrap along construction seams and less-visible edges. Keep density coherent
across the asset family; reserve extra space for details that need it.

Connect image textures to an exporter-supported material, normally Principled
BSDF. Base color and emission use sRGB; roughness, metallic, normal and AO use
Non-Color. For a tangent-space normal map, connect Image Texture → Normal Map →
Principled Normal. A height map uses Bump; sending an RGB normal map into Bump's
Height input produces the wrong interpretation.

glTF metallic-roughness textures use G for roughness and B for metallic; occlusion
uses R when packed with them. Match channels and normal-map convention to the
actual inputs instead of inferring everything from a filename. A generic AO
connection is not automatically recognized as glTF occlusion.

## Baking when necessary

Decide how each detail is carried before baking anything:

| Detail                                                      | Carry it with                                          |
| ----------------------------------------------------------- | ------------------------------------------------------ |
| Silhouette, openings, broad edges, moving parts             | Real geometry                                          |
| Fine bevels and shallow relief that leave the outline alone | A tangent-space normal map baked from a high-poly mesh |
| Lasting cavities and contacts within one rigid part         | Baked ambient occlusion (AO)                           |
| Repeating grain or microtexture                             | A tiling material map at its own scale                 |

A normal map cannot fix a malformed silhouette, close a gap or undo a bad bevel,
so review the low-poly mesh without maps first. Skip the high-poly source when
authored bevels and plain materials already read at the asset's camera.

Baking requires usable UVs, the intended selected/active objects, and an active
target image node for each affected material. For base color, exclude direct and
indirect lighting. Use the intended triangulation before baking tangent normals,
then preserve it through export. Choose padding for the texture's resolution and
expected mip levels; inspect projection errors at tight intersections.

For a high-to-low bake, keep the high-poly source, low-poly target and any cage
as separate objects named so their parts pair up. Finish the low-poly's
transforms, shading normals, UVs and triangulation first; changing any of them
later invalidates its bakes. Give it non-overlapping UVs. Fill normal targets
with neutral (0.5, 0.5, 1) and AO targets with white, so unhit texels stay
harmless. Choose cage extrusion or ray distance from the local thickness: a
longer reach can hit the opposite wall or a neighbouring part. When neighbours
contaminate the projection, move each matched high/low pair apart by the same
small offset, bake, then restore the assembly before export.

Bake AO with the occluders that stay put. Do not bake one moving part's shadow
into another, such as a jointed leg into its body; leave changing contacts to
runtime lighting. To shrink a normal map, decode texels to vectors, average and
renormalize; resize AO as a scalar. CatKit's GLB carries no tangents, so the
playground and engines rebuild them, and that can disagree with the bake on
curved, mirrored or rotated islands. Check normal-mapped parts in the
playground, and fix a mirrored or rotated island's UVs rather than flipping the
green channel.

A Blender job has about three minutes, export included. Bake one representative
part at low samples first, size the texture for the closest required view, and
split a large asset's bakes across refinements.

Inspect the high-poly, the low-poly without maps and the baked low-poly from one
view under raking light: the bake should restore a known removed feature. Seams
that appear only at a distance point to padding or mips; patches on flat faces
point to the cage or ray distance; an extra highlight on an edge points to bevel
modifiers. Check the geometry before rebaking.

Only attempt a bake if the available tool run can complete it and preserve its
images. A node graph without saved or embedded image data is not a deliverable.
Do not claim procedural detail survived export merely because the GLB exists.

## Verify coverage

Inspect a checker or recognizable pattern before expensive final texture work.
Review stretching, mirrored text/details, seams and atlas bleeding. Then use
`blender_inspect_model` on the exported GLB from views that expose the front,
sides and back. Check the reported images and material results. State any missing
texture access, unavailable bake or incomplete coverage explicitly.

The compact saved-revision report includes `imageCount` and `meshesWithoutUV`.
Confirm a textured revision reports actual images after reimport. The model
inspector’s Textures section also shows the embedded maps from the selected GLB.
A nonzero image count alone does not establish good coverage: inspect seams,
orientation and density in both close model views and the scene.

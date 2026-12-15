---
name: stylized-low-poly
description: Author cohesive stylized game props and environments with deliberate silhouette, economical geometry, and shared flat-color or gradient palettes. Use for Kenney-like low-poly craft, not realism or indiscriminate mesh decimation. For smooth, rounded console-quality stylized work, use polished-stylized.
---

# Stylized low-poly craft

Start from the pack's style and intended camera. Decide what identifies the asset
at game distance: the cart's open bed and wheels, a chair's back/seat gap, a tree's
crown and trunk. Allocate geometry to those proportions and negative spaces.
Flat shading alone does not establish this style.

Use `read_asset_study` to see the actual shaded, triangle-wire and small-screen
examples: `cart`, `chair`, or `tree`. `palette` explains UV color ramps and the
injected Blender helpers. `barrel` and `handcart` are approved props made in
CatKit, with their authored job code: a profiled shell and a plain-part assembly. The tool returns measured geometry, authored notes,
and a contact sheet; it is the runtime route to the local field guide. These are
small CC0 Kenney studies, not templates to substitute for the user's subject.
Local source index: [illustrated field guide](references/field-guide.md).

## Make the important shape work

Block out the whole asset before surface details. Compare width/height, mass
distribution, support thickness, gaps, overhangs and curved profiles. For a
character or other multi-part asset under a tight budget, write the triangle
allocation per part into the brief first, keeping a reserve for later parts,
and have the blockout reviewed with `review { mode: "blockout" }` before
detailing. Exaggerate
a functional feature only when it improves the selected view. Repetition should
share dimensions and palette roles, with variation concentrated where useful.

Put vertices at silhouette changes. Start small props with about 8–12 sides for
round sections, then inspect the actual camera; a hero wheel may need more, a
distant peg fewer. This is a starting choice, not a triangle ceiling. Budget the
whole visible scene, instance count, screen size and materials. Exported glTF
vertices split at normal/UV seams, so report triangles and materials alongside
vertices. Do not decimate a clean profile just to hit an arbitrary count.

Model a detail when it changes contour, a visible opening, contact shadow or
construction. Use a palette/texture when it only changes color. Prefer broad
planes with purposeful bevels over tiny bevels everywhere; use real thickness
where the camera sees an edge. Flat-shade intentional facets; selectively smooth
curved parts when that supports the art direction. Avoid random vertex jitter,
dense wood grain and scattered accent colors as substitutes for designed shape.

For a character with a painted reference and a tight triangle budget, keep the
head, cheeks and nose volume in the mesh, and paint expression details onto a
coherent face UV region. Separate polygon eye discs, eyebrow wedges and mouth
strips can make a soft face look assembled from blocks. Use those only when the
reference calls for that construction. Compare the expression and facial
proportions with the reference in front and three-quarter renders.

For foliage, design a few broad canopy masses and a purposeful trunk silhouette.
Leafy, soft or see-through foliage is built from cutout cards instead: load
`foliage`.
Ground-cover blades should read as ground cover beside the hero, not as repeated
waist-high crystals. Check their world-space height before making many instances;
vary clump size and spacing in groups with clear gaps. Fabric needs a thin edge,
a supported span and a shallow sag or pitched profile; thick rectangular stripes
on a box read as a rigid slab even with the right colors.

## Share color intentionally

Use `project_palette` to list/save named project colors. A build gets the pack's
only palette; with several, supply `paletteId` to `blender_create_model` or `blender_refine_model`. The immutable revision receives
its own embedded image; later palette edits affect future authoring, not old GLBs.
Inside the job:

```python
atlas = catkit_make_palette()  # uses selected catkit_palette
body = catkit_profile_mesh("Body", [(0, .35), (.5, .43), (1, .35)], segments=10)
catkit_assign_palette(body, atlas, "Oak", axis="Z", gradient=True)
# Assign selected polygon indices a second named region without a new material:
catkit_assign_palette(body, atlas, "Iron", gradient=False, faces=[20])
```

Use the saved palette's actual names, not necessarily Oak/Iron. Create the atlas
once per job and reuse it across objects. The helper reuses an unchanged atlas
from the isolated native source during refinement and keeps its UV channel
consistent across primitive and custom meshes. Optional shadow/base/highlight colors
form a vertical ramp; missing endpoints use the base. UVs deliberately sample
strip centers, avoiding neighboring colors. After the job code runs, each color's
ramp is resolved over that color's world extent in the whole model, so painting
before rotating, segmenting or joining is safe and touching trim stays seamless.
Avoid `local=True` (a ramp fixed to one part's bounds) on beams, trim or any
segmented run: each part restarts the sweep and reads as banding. The job report
warns about such parts. See `read_asset_study` topic `palette` for details.
For supplied artwork, decals or painted atlases, use `blender-uv-texturing`.

Stains, moss, soot, chipped paint and markings on palette parts are paint, not
geometry: boxes laid on a surface z-fight, and faces cut in for them add
triangles, degenerate edges and revisions. Paint them with
`catkit_paint_surface(parts)` (the `surface-painting` skill), which gives just
those parts a texture baked from their palette colours and paints by place:
upward faces, crevices, edges, a projection from above. Keep the shapes flat and
crisp so they match the palette style.

## Judge the exported result

Inspect the saved GLB with its texture, and with `view: "wireframe"` when topology
matters.
Check recognition at the intended screen footprint as well as close-up. Compare
an asset family in one scene for consistent proportions, value range, edge
softness and detail density. A tiny preview can hide seams; a close render can
hide over-detail. Report real counts, dimensions and any visual-review limits;
keep the revision in progress until the requested result has been inspected.

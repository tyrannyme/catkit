---
name: reference-to-model
description: Reconstruct or revise a CatKit model from supplied images, keeping visible proportions and separating observed features from inferred geometry. Use when a model must match a reference image, photo, concept or turnaround.
---

# Reference to model

Build the visible structure before decorative detail. A convincing front view
does not establish that the back, depth or physical dimensions match a reference.

## Read the evidence

Read `pack_context`, then use `read_reference_image` for the relevant reference
IDs. Include pack style references as well as the model's construction references.
Record the following in the model brief with `plan_model` or `edit_model`:

- The few silhouette features that make this asset identifiable.
- Major proportional relationships visible in the image, such as handle length
  relative to the body, opening size or wheel spacing.
- Likely camera type and viewing angle; separate perspective distortion from
  actual shape. Do not claim exact dimensions from an uncalibrated photograph.
- Parts that need separate materials, pivots, or future movement.
- Hidden surfaces, depth and scale that must be inferred.

For multiple views, identify conflicting details and choose a consistent basis.
Favor a calibrated orthographic view for measurements when one exists. Do not
force inconsistent concept views into a fictitious exact match. Explain a
meaningful unresolved conflict; make routine hidden-side choices consistent with
the object's construction and pack style.

## Build and compare

1. Create a model brief if needed, then use `blender_create_model` for its first
   geometry or `blender_refine_model` for an existing selected revision. Follow
   `blender-modeling` for the isolated-scene code contract.
2. Start with primary masses, thickness, ground contact and functional openings.
   Give important joints and attachments their correct position early. For a
   multi-part asset, first add the construction plan to the brief: which
   reference features are modeled and which are painted, triangles per part and
   materials. Decide how the reference achieves each look: a soft painted face
   on a rounded head is not the same construction as eyes, muzzle and teeth
   assembled from separate polygons. Then build a blockout of the masses and
   those structural features and ask for `review { mode: "blockout" }`
   before detailing.
3. Judge the returned preview against the reference, the image rather than only
   the numbers. When it hides what you need, open the `blender_inspect_model`
   view closest to the reference, or views that expose depth and hidden
   intersections.
4. Compare silhouette and ratios before adding bevels, seams or texture detail.
   State actionable mismatches such as “the opening is too narrow relative to the
   body.” Use numbers only when there is a defensible measurement.
5. Refine the largest discrepancy and compare the new preview. Stop when the requested fidelity is met or identify the specific remaining
   limitation; do not spend repeated revisions polishing invisible features.

For a very simple asset these can be one construction pass and one review.
For a close reference match, retain the same review view across revisions so
changes in camera framing do not masquerade as improvements in geometry.

## Coverage and honesty

A front-projected image is not complete texturing for a closed 3D object. Review
sidewalls and the back, and use `blender-uv-texturing` if the reference must become
a fitted texture. Do not bake the photograph's lighting into an otherwise PBR
material without a deliberate style reason.

Report what was matched, what was inferred and what remains unverified. A visual
comparison is not proof of topology, rigging or engine readiness; `asset-review`
owns the delivery check.

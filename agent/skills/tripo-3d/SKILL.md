---
name: tripo-3d
description: Decide when to generate a model with Tripo (text, image or multiview to a textured GLB) rather than build it in Blender, and take a Tripo result to a finished asset. Use when the request is an organic, complex or sculpted subject, a quick match of a concept image or turnaround, realistic or high-detail textured output, or names Tripo.
---

# Tripo 3D

`generate_3d_model` and `process_3d_model` call Tripo, a paid text/image-to-3D
service (credits, $0.01 each). They ask for approval the way concept images do,
and the card shows the credits and dollars. They need the user's Tripo key under
Settings → Connections; if it is missing, say so and build in Blender.

## Tripo or Blender

Reach for Tripo when the subject is hard to block out from primitives and a
textured starting point is worth the credits:

- organic or sculpted forms: creatures, characters, plants, rocks, statues,
  ornate or weathered props;
- matching a concept image or turnaround sheet quickly;
- realistic, baked or high-detail textured output, which CatKit keeps (do not
  strip Tripo's textures unless the pack asks for a palette look).

Build in Blender instead when the asset is simple or hard-surface (crates,
barrels, walls, buildings), must match a pack's palette atlas or triangle budget
exactly, belongs to a parametric family (pack modules), is voxel, PS1 or painted
low poly, or needs a clean construction you will keep editing as a script. A
Tripo mesh has no script: later changes are Blender `code` on the saved scene, or
another Tripo task.

## A Tripo result is a starting point

Tripo does not know the brief's scale, orientation or budget, and its topology
is not hand-built. CatKit grounds every Tripo GLB as it saves it (base at Y = 0,
centred on X and Z), and generation is capped at the model's triangle budget
(its own, else the pack's, else 25,000; `pack_context` shows it) unless you pass
a larger `faceLimit`. After every Tripo revision:

1. Look at the render and the `checks` in the result. They show the triangle
   count, real-world size, ground contact and pivot.
2. Fix with `blender_refine_model` `code` (it runs on the selected revision's
   GLB): rotate so the front faces -Y in Blender (+Z in the GLB), scale to the
   brief's real size, move the origin to the bottom centre, apply transforms,
   remove stray or duplicate parts, decimate toward the budget.
3. Restyle only when the pack asks for it: remap Tripo's textures into the pack
   palette (`catkit_assign_palette`) or bake them to the palette atlas. To
   recolour part of the texture, touch it up, or make part of it glossy,
   metallic or fabric-textured, use `catkit_paint_surface` (the
   `surface-painting` skill): it paints the Tripo texture by place, picks regions
   by colour, box or rig bone, and recolours while keeping the painted shading.
   Thresholding colours over the whole atlas in numpy speckles boundaries and
   catches every region of that colour, such as sleeves with the shoes.
4. Have it reviewed with `review`, as any model. Tripo output that was never inspected or fixed is not ready.

## Choosing inputs

- Have a turnaround or several views of the same object? Use `source: multiview`
  with `views` (front plus at least one more): the most faithful input.
- One clean concept image on a plain background: `source: image`. Generate one with
  `generate_reference_image` first (the asset alone, plain background, three-quarter
  view) when the pack has none; text-only generation guesses more.
- Text only: `source: text` with shape, material, style and scale in the prompt.
- Models: the default, P2 (`P2-20260801`, about 110 credits textured), makes game
  assets with native quad topology (48-50,000 triangles), ready to rig and use in
  a game: the web app calls it Smart Mesh. Use it for characters, creatures and
  props. v3.1 (`v3.1-20260211`, 20-30 credits) makes high-detail sculpts whose
  dense triangle soup needs retopology before rigging; choose it only when surface
  detail matters more than topology. `faceLimit` defaults to the model's budget,
  held within the Tripo model's range (P2 48-50,000, P1 50-20,000). `smartLowPoly`
  (+10) and `detailedGeometry` are v3.x options.
- `texture: false` is cheaper (bare geometry) when you will texture it in Blender.
- Try one generation at a time. Never loop paid generations to hunt for a better
  seed unless the user asks; vary `textureSeed` to change only the texture.

## Follow-ups with `process_3d_model`

Each saves a new revision (the old one stays) and shows its own credits:

- `texture`: retexture from a `texturePrompt` or a reference image. 10-30 credits.
- `retopology`: Tripo's smart low-poly at `faceLimit` 500-20,000 triangles
  (35 credits; quads 40, arriving as FBX and converted, which triangulates them).
- `convert`: `faceLimit`, `pivotToCenterBottom`, `flattenBottom`, `scaleFactor`,
  `textureSize` (5-10 credits). Cheap for a pivot fix, but Blender code is free.
- `rig`: free check, then a skeleton (25 credits), optionally up to five preset
  animations at 10 credits each in a second revision. Play them with
  `play_model_clips`. Key custom clips on Tripo's skeleton with
  `imported-rig-animation`.

Prefer free Blender fixes for scale, pivot, orientation and decimation; spend
credits on what only Tripo does (new geometry, textures, rigs).

## When waiting stops

A timeout or cancel does not cancel the Tripo task, which may finish and be
charged. The error names the task ID: save it with `collectTaskId` instead of
generating again. If a result was charged but could not be saved, the error says
so with the same ID.

## Provenance

Every Tripo revision records the task ID, model version, inputs and credits; the
version panel shows them. Tripo output is AI-generated: do not credit it as hand
built, and keep the user's `provenance` fields for their own work.

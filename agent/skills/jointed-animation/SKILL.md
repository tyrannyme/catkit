---
name: jointed-animation
description: Give a model built from rigid parts named animation clips such as walk, hit and die, by turning and moving its parts at joints without skinning. Use for creatures, toys and machines whose parts move as solid pieces, and for windmills, wheels, fans and coins that keep turning.
---

# Jointed animation

A jointed model is made of separate rigid parts that move at joints: a slime that
squashes, a bat whose wings flap, a toy with swinging limbs. Nothing bends; each
part keeps its shape. Characters that need bending skin, such as limbs with
elbows and knees or a swaying tail, use the `skinned-animation` skill instead.
For timing, weight and overlap in any clip, load `character-animation` too.

## Build parts for joints

- Make each moving part its own mesh object, named by its role (`body`, `wing_l`,
  `leg_r`). Parts that never move relative to each other can share one object.
- Put each part's **origin at its joint**: a leg at the hip, a wing at the
  shoulder, a lid at its hinge. The part turns about its origin. Move geometry,
  not the object, to place the origin: `obj.data.transform(...)` then set
  `obj.location` to the joint.
- **Parent** each part to the part it hangs from (`leg.parent = body`, keeping its
  world place with `leg.matrix_parent_inverse = body.matrix_world.inverted()`).
  Moving a parent carries its children, and only its children: build the chain
  root → body → head → eyes, and body → wing → wing spars. Every detail that sits
  on a moving part (eyes, cheeks and mouth on a head, spars on a wing, toes on a
  foot) must be that part's child, or it stays behind when the part moves. The
  create/refine report warns about details left behind.
- To move the whole model, as in a fall, key one root. An empty at the feet makes
  a good root: everything else descends from it, and turning it tips the model
  over at the ground.
- Let parts overlap a little at each joint so turning does not open a gap. A
  ball-shaped end or a socket hides the seam through the whole range of motion.
- Keep the model standing in its rest pose, as it should appear when still. The
  rest pose is what the geometry checks, previews and Godot measure.

## Describe clips

Inside `blender_create_model` or `blender_refine_model` code:

```python
catkit_add_clip("walk", {
    "leg_l": [(0, {"rotate": (25, 0, 0)}), (0.4, {"rotate": (-25, 0, 0)}), (0.8, {"rotate": (25, 0, 0)})],
    "leg_r": [(0, {"rotate": (-25, 0, 0)}), (0.4, {"rotate": (25, 0, 0)}), (0.8, {"rotate": (-25, 0, 0)})],
    "body": [(0, {}), (0.2, {"move": (0, 0, 0.03)}), (0.4, {}), (0.6, {"move": (0, 0, 0.03)}), (0.8, {})],
}, loop=True)
```

- Keys are `(seconds, pose)` per part. A pose is relative to rest: `move` in
  metres, `rotate` in degrees about X, Y and Z at the part's origin, `scale` as a
  factor (one number or three). Omitted channels stay at rest; `{}` is rest.
- Axes are Blender's: X right, −Y front, Z up. Rotating about X swings a part
  forwards and backwards; about Y tilts it sideways; about Z turns it.
- A child's keys add to its parent's motion, so a wing keyed on a bobbing body
  bobs too.
- `loop=True` for cycles such as walk or idle. Every part of a looping clip must
  end in the pose it starts in, or a whole turn from it; a part keyed over only part
  of the clip holds that pose before its first key and after its last. Clips that play once, such as hit
  and die, should start at rest; hit returns to rest, die ends in its final pose.
- Wheels, blades, fans and coins turn all the way round with two keys:
  `"blades": [(0, {}), (2, {"rotate": (0, 360, 0)})]`, looping at an even speed. Put
  the part's origin on its axle. More turns are `720` and so on, a negative angle goes
  the other way, and a turn takes at least three frames.
- Clip names use letters, digits, `_` and `-`. Use the names the brief asks for;
  game packs usually want `walk`, `hit` and `die`.
- Clips are saved with the model. Later refinements keep them: `catkit_clips()`
  returns them, calling `catkit_add_clip` with an existing name replaces that clip
  and `catkit_remove_clip(name)` deletes one. Renaming a part keyed by a clip
  breaks that clip until it is replaced.

## Motion that reads

- **walk**: legs or wings alternate, and the body bobs twice per cycle, at the
  passing poses. A slime squashes and stretches: wider and lower, then narrower
  and taller, keeping its base on the ground. 0.6 to 1.0 s per cycle.
- **hit**: a quick recoil away from the blow within about 0.1 s, then a slower
  settle back to rest. 0.3 to 0.5 s.
- **die**: a short anticipation, then a fall, collapse or burst that ends at rest
  on the ground, not through it. 0.8 to 1.5 s.
- Exaggerate for small game pieces. Motions under about 5° or 1 cm do not read
  at game scale.

## Review

The create/refine result lists the clips. Call `play_model_clips` to play them in
CatKit's viewport. It returns one row of frames per clip and flags clips that move
nothing, loops that jump and parts that go below the ground. Look at every frame:
parts must stay joined at their pivots and each clip must read as its name. Fix
problems with a refinement before setting the model ready; ready review plays the
clips again, and a defect keeps the model in progress.

GLB keeps one animation per clip and the FBX copy one take per clip. Neither
format has a loop flag, so CatKit records it in the GLB animation's extras and in
the store ZIP's manifest. The Godot pack check plays every clip from both files.

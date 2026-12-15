---
name: facial-expressions
description: Give a character a face that blinks, talks and emotes, with named expressions that ship as morph targets and clips that key them. Use when a character or creature must change expression, not just move its head; load polished-character or surface-painting for the face itself, and skinned-animation or jointed-animation for the body.
---

# Facial expressions

An expression is a named morph target: a weight from 0 to 1 that a game sets at any
time, mixes with others and keys in clips. Buyers expect at least a blink. There are
two tools, for two kinds of face, and using the wrong one is the usual failure.

- **Painted features** (eyes, mouths and brows that are paint): `catkit_face_layer`.
- **Modelled features** (a nose, cheeks, a snout, a jaw that is geometry):
  `catkit_add_expression`.

## Painted features don't bend

Never close a painted eye by squashing the surface under it. It was tried on a chibi
head with plenty of vertices: the lash line shredded into pieces, the cheek crumpled
and an opened mouth pulled the face into a beak. Paint needs a separate state instead.

`catkit_face_layer(head, rect, name="Face", size=1024, lift=None, roughness=None)` makes
each state its own patch, cut from the head's own front faces and painted in the same
coordinates as the head's decal. At rest it lies under the skin. Its expression lifts it
straight out, over the paint beneath.

```python
def lid(u, s):  # the same u and s as the eye it closes
    return [
        {"polygon": [(u - 0.13, 0.34), (u - 0.13, 0.5), (u - 0.09, 0.56), (u, 0.575),
                     (u + 0.09, 0.56), (u + 0.13, 0.5), (u + 0.13, 0.34),
                     (u + 0.06 * s, 0.3), (u - 0.06 * s, 0.3)], "color": "skin"},
        {"stroke": [(u - 0.125 * s, 0.355), (u - 0.06 * s, 0.31),
                    (u + 0.05 * s, 0.31), (u + 0.125 * s, 0.37)],
         "width": [0.006, 0.02, 0.02, 0.006], "color": "#151517"},
    ]

rect = (cx - r, cx + r, cz - r, cz + r)  # the same rect as the head's decal
layer = catkit_face_layer(head, rect)
layer.patch(["blink", "blink_l"], (0.17, 0.45, 0.28, 0.59), lid(0.31, 1))
layer.patch(["blink", "blink_r"], (0.55, 0.83, 0.28, 0.59), lid(0.69, -1))
layer.patch("aa", (0.42, 0.58, 0.14, 0.3), [
    {"ellipse": (0.5, 0.22, 0.07, 0.07), "color": "#6d2233"},
    {"ellipse": (0.5, 0.185, 0.045, 0.03), "color": "#d9707d"},
], grow="open")
face = layer.save()
```

- `patch(names, box, shapes, grow)`: `box` is `(u min, u max, v min, v max)` in the
  decal's 0-1 coordinates, y up. It must hold every shape, and stops at the edge of the
  head if it runs past. `grow` is which way it appears: `"down"` from its top edge for lids, `"up"` from its bottom
  edge, `"open"` from its middle for mouths. Shapes are `catkit_paint_image` shapes.
- **Colour `"skin"`** is the head's own colour around the box, read from its texture or
  material, so use it for anything that must vanish into the face. It is one flat colour,
  so paint a lid to end at its lash line: skin below the lash would cover the blush.
- **Cover the whole feature.** A patch hides what is beneath only where its shapes paint,
  so a lid must cover the eye, its lash line and the lash's outer wing. Anything left out
  stays visible through the closed lid, and the expressions sheet shows it.
- **Paint and shape the head first.** Patches are cut from the head as it is when `save()`
  runs, so change the head and they must be made again. Hair over the forehead is fine.
- `save()` returns one mesh with one cutout material, and replaces an earlier one of that
  name. Attach it to the bone or part the head rides on: `attach={"Face": "head"}`, or
  parent it to a jointed head. Give a second face in the model its own `name=`.
- A smile is a skin patch over the rest mouth with a new curved stroke on top. Brows are a
  patch of their own and need no skin: they sit on bare forehead.
- Triangles follow the head: a patch uses the head's own faces in its box, so about 10 on
  a low-poly head and 100 to 200 on a smooth one of 3,000 triangles. Budget for them.
- A patch that repaints an eye, such as an angry one, covers it, so it won't mix with a
  blink. Say which expressions mix when you report them.

A lid's in-between weights read as a half-closed eye, so a clip can pass through them or
hold one. A mouth opens from its middle in the same way. Their edges are hard: a patch
crosses the skin along a line, it doesn't bend.

## Modelled features

`catkit_add_expression(mesh, name, regions)` moves soft regions of real geometry.
Vertices carry their UVs along, so do this only where nothing painted crosses the
region. Each region is in the scene's metres:

```python
catkit_add_expression(head, "snarl", {"at": (0.03, -0.2, 0.31), "radius": (0.03, 0.05, 0.02),
                                      "move": (0, -0.004, 0.006), "mirror": True})
```

`at` is the centre, `radius` one number or X, Y, Z. `move` shifts vertices and `scale`
scales about `at`; both apply fully within `core` (0.5 of the radius by default) and ease
to nothing at the radius. `mirror` adds the same region across X. Several regions go in a
list. It works on a list of meshes and skips those a region doesn't reach. A repeat call
replaces the expression; `catkit_remove_expression(mesh, name)` removes it and
`catkit_expressions()` lists them all.

- Keep moves small: a few percent of the head. Large moves on a smooth surface crease its
  shading.
- It needs vertices. The report warns when an expression moves fewer than 12. Add them
  with `catkit_add_vertices(mesh, at, radius, cuts=1)` first, which keeps UVs and weights.
- A live modifier would lose the shape keys at export, and the job refuses that. Soften
  and bake first: `catkit_soften(head, r)`, `catkit_apply_modifiers(head)`, then
  `catkit_add_expression`. The same goes for `catkit_add_vertices`, which refuses a mesh
  that already has expressions. Build the shape first, expressions last.

## Names

Use these names, so a game can drive any character the same way. They follow VRM's
presets.

| Purpose  | Names                                                                    |
| -------- | ------------------------------------------------------------------------ |
| Blinks   | `blink`, with `blink_l` and `blink_r` sharing its patches                |
| Emotions | `happy`, `angry`, `sad`, `surprised`, `relaxed`                          |
| Speech   | `aa`, `ih`, `ou`, `ee`, `oh`: the five vowel mouths, which lip sync uses |

A small prop-sized character can stop at `blink` and `aa`. A hero gets the lot. Don't make
expressions the brief doesn't need: every patch costs triangles.

## Clips

`catkit_add_clip` keys expressions beside parts and bones, or alone:

```python
catkit_add_clip("blink", expressions={"blink": [(0, 0), (0.0833, 1), (0.1667, 0)]})
catkit_add_clip("talk", {"head": [(0, {}), (0.5, {"rotate": (4, 0, 0)}), (1, {})]}, loop=True,
                expressions={"aa": [(0, 0), (0.25, 1), (0.5, 0.2), (0.75, 0.9), (1, 0)]})
```

Weights run from 0 to 1, keyed in seconds, at least one frame apart. A looping clip must
end at the weight it starts at. A blink closes in two or three frames and opens over
three or four, every few seconds, never on a regular beat.

## Check it

Look at `blender_inspect_model` with `view: "expressions"` after every change: the rest
pose, then each expression at full weight, from one camera on where they move. Judge the
sheet at full size. A lid must match the skin and hide the eye entirely, a mouth must sit
where the rest mouth was, and modelled regions must have no creases. Ready reviews get the
same sheet. Play the clips with `play_model_clips`; Godot plays them from the GLB and FBX in
the pack check, and in the Model view the user can turn each expression on from its chip.

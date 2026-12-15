---
name: painted-low-poly
description: Build painted low-poly models, characters or props of a few hundred triangles whose face, hair strands, cloth folds and soft shading are painted into one small texture, by fitting rings to a model sheet and projecting the sheet onto the mesh. Use when the request gives a triangle budget in the hundreds with painted detail, uses the hashtag such models are shared under (#256fes, for 256 faces), or asks for a low-poly version of an illustrated or anime character.
---

# Painted low poly

A painted low-poly model is a silhouette of a few hundred triangles carrying a painted
picture. Neither half is drawn by hand here: the geometry is fitted to a model
sheet with measurements, and the texture is the sheet itself, projected onto
the mesh and cut into one atlas. Everything depends on the sheet.

## 1. The model sheet

You need orthographic views of the subject at one scale: front, a side profile
and back. A single illustration or three-quarter render is not enough. Generate
the sheet with `generate_reference_image`, attaching the user's reference:

> A clean character model sheet of the character in the attached image, for
> texturing a low-poly 3D model. Three full-body views side by side at exactly
> the same scale, with heads and feet aligned on the same lines: FRONT view on
> the left, SIDE PROFILE in the middle (turned 90 degrees, facing the right
> edge of the image), BACK view on the right. Strictly orthographic, no
> perspective. A-pose: arms straight, about 25 degrees from the body, legs
> straight, feet flat. Same character and painted style as the attachment
> [list the colours, outfit and props]. Soft even lighting with gentle painted
> shading in the folds and strands, no cast shadows. Plain flat medium grey
> background (#808080), no text, nothing else.

Check the image before building: three separate figures on a flat background,
aligned heads and feet, the same outfit in every view, hands apart from the
body. Regenerate rather than build on a sheet whose views disagree.

## 2. Measure

```python
views = catkit_views(catkit_references[SHEET_ID], ("front", "left", "back"), height=1.55)
front, side = views["front"], views["left"]   # "left": the profile facing the drawing's right edge
views["right"] = side.mirrored()              # the other side, assuming symmetry
for z in [i / 20 * 1.55 for i in range(21)]:
    print(round(z, 2), front.span(z), side.span(z))
```

`view.span(z, at)` is the drawing's run of figure pixels at height z nearest to
horizontal position `at`, in metres; `view.width(z, at)` gives (width, middle).
Print a table of spans first and plan the parts from it: where the hem, the
sleeves, the neck and the hair end. A span measured exactly at a boundary picks
the wrong part - a hem measured at its edge returns a leg - so measure a
couple of centimetres inside each part.

## 3. Build from rings

```python
def ring(z, at=0.0, side_at=0.0, depth=None, y=None, scale=1.0):
    width, x = front.width(z, at)           # across the model
    d, h = side.width(z, side_at)           # front to back; the profile's right is -Y
    return ((x, -h if y is None else y, z), width, (d if depth is None else depth) * scale)

legs = [catkit_loft(f"Leg {s}", [ring(.07, .1 * s), ring(.34, .1 * s), ring(.5, .1 * s), ring(.68, .09 * s)],
                    sides=4, spin=45, caps=("open", "open"), axis="Z") for s in (-1, 1)]
```

`catkit_loft(name, rings, sides, caps, spin, axis, profile)` builds one part
through rings of (centre, width, depth); width and depth are the ring's full
extents. Use `axis="Z"` for upright parts (torso, legs, head, hair) so rings
stay level; without it rings turn with the chain, which suits arms and sleeves.
`profile` sets your own ring shape. Give the head a wide flat face plane, so
the eyes land on one face that looks to the front:
`profile=[(-.8, -1), (.8, -1), (1, -.1), (.55, .95), (-.55, .95), (-1, -.1)]`.
`catkit_panel(name, rows)` builds sheets: long hair hanging down the back, a
fringe, a card.

Budget a 256-triangle character roughly as: head 25-35, hair 35-45, torso
40-50, sleeves 10 each, arms 16 each, hands 6-8 each, legs 24 each, feet 10
each, small props 8. Four-sided limbs and hands, five or six for sleeves, six
to eight around the torso and hair. Spend triangles on the silhouette, not on
surfaces the paint covers. Leave ends open where another part hides them:
`catkit_drop_hidden` then removes faces no camera can see.

Hair is a shell around the head (a loft with a point cap), with its front
faces below the fringe deleted so the face shows, plus panels for long hair.

## 4. Check the fit, then paint

```python
body = catkit_join("Character", parts)       # one mesh, a vertex group per part
print("hidden faces removed:", catkit_drop_hidden(body))
print("fit:", catkit_fit_check(body, views))
catkit_atlas_uvs(body, focus=("Head", "Hair"), focus_scale=1.6)
hair = [front.color((-.12, -.05, 1.3)), views["back"].color((0, .1, 1.2))]
skin = [front.color((.1, 0, .3)), front.color((.1, 0, .45))]
shirt = [front.color((0, -.1, .8)), front.color((-.08, -.1, 1.0))]
print(hair, skin, shirt)                      # check none of them is the background
palette = {"Hair": hair, "Shirt": shirt, "Leg -1": skin, "Leg 1": skin}
atlas = catkit_project_views(body, views, size=256, weights={"left": .6, "right": .4}, palette=palette)
body.data.materials.append(catkit_view_material("Character", atlas))
```

`catkit_fit_check` returns IoU per view and sends its overlay back with the
preview: green where model and drawing agree, red where the model sticks out
past the drawing, blue where the drawing has something the model lacks. Read
it every revision and move rings until limbs, sleeves, hem and hair have no
broad red or blue bands; aim for 0.85 or better in each view. Paint lands
where the geometry is, so a mismatch shows as wrong colours: skin on a sleeve,
background at an edge, an eye from the profile on a cheek. Fix those in the
geometry first.

`catkit_atlas_uvs` unwraps every part as one continuous island along its seam
(catkit_loft puts one down each part's back), so paint flows around a part
without breaks; `focus` gives the face more texels. `catkit_project_views`
paints each texel from the views that see it unobstructed and inside their
drawing's silhouette, favouring the one facing it most squarely; trust a
mirrored profile less with `weights`. Texels no view sees continue their own
part's colours. `palette` names the colours a part may take from the drawings,
picked with `view.color(point)` at a few places on that part, light and
shadow: where a drawing shows something else at the part's surface - an eye
next to a hair lock, an arm beside the shirt - that view is skipped there.
Give it every single-material part (hair, clothes, skin) and leave the face,
props and anything many-coloured out. Don't write your own sampling or UV code
around these; if a region keeps the wrong colours, refit the geometry or adjust
that part's palette.
`catkit_view_material` is unlit and smoothly filtered: the painted light is all
the light.

## Judging

Compare the preview with the sheet at full size and at thumbnail size. The face
must read from the front and in three-quarter view; hair, sleeves and hem must
have the drawing's shapes; no patches of the wrong colour. Check the report's
triangle count against the budget and that there is one texture of at most
256×256. Failing signs: a stiff tube figure with the sheet stretched over it,
smeared stripes on side faces (add rings or fit the profile), a blank face
(the head's front is hidden behind hair, or its faces look sideways).

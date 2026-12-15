---
name: polished-character
description: Build a polished stylized character - anime, chibi, animated-film or console-platformer look - from a reference sheet or description, with a painted face, sculpted hair masses, layered clothing and accessories. Use with polished-stylized for any humanoid or creature character that needs a face, hair or an outfit.
---

# Polished stylized characters

A character is judged first by its face and hair, then by its silhouette and
outfit. Each needs its own technique; modelling them all as primitives makes a
doll. Load `polished-stylized` too for surfaces, softening and colour.

## Read the sheet before building

Measure the reference in head heights, from the front and side views, and write
the numbers into the brief: total height, head height and width, shoulder
width, waist, leg length, how far the hair reaches down and behind, and the
size of hands and boots. A chibi figure is about three heads tall with the head
a third of the height; arms and legs are short, soft and thicker than real
ones. Keep the sheet's proportions even when they look extreme; they are the
character.

Compare every render with the matching panel of the sheet: the front preview
with the front view, the side with the side, the back with the back. Name the
differences you see and fix the biggest first: silhouette and proportions, then
the face, then the hair, then the outfit.

## Build in stages

A job runs Python for about three minutes and takes at most 20,000 characters,
so build a character over several refinements, each one adding a layer and
keeping the rest: blockout (body, head, hair mass, outfit masses), then face,
then hair, then outfit, then accessories and small details. Add each layer as
`blender_refine_model` `code` on the saved scene, so later steps find earlier
parts by name; fix a layer with `edits` to that layer's script, which reruns it
on the layer below. Name parts by role
("Hair clump back 3", "Boot left sole") and keep left and right as mirrored
pairs built from one function.

## Body

Build limbs with `catkit_sweep` through joint positions, tapering the widths
(thigh, knee, ankle), so they are smooth and soft. A character that will be animated
stands in a T-pose, arms straight out, for `humanoid-characters`' standard skeleton. Hands can be simple mitts
with a thumb; fingers rarely read at game distance. Skin is one smooth material
with a little roughness. Hide what clothing covers instead of modelling it.

## Face: paint it

Anime and cartoon faces are painted, not modelled. Model the head as a smooth
shape - a sphere with fuller cheeks and a small soft chin, the front slightly
flattened - with no nose or mouth geometry, and give it the skin material. Paint
the features straight onto it with `catkit_paint_surface(head).decal(shapes,
rect, "-Y")`, where `rect` is the head's front extent, so shape coordinates
match the face. The decal lands only on the skin facing the front, never on the
back of the head, and the head needs no UVs or face material of its own (see
the `surface-painting` skill). The preview after the job adds a close-up of the
face: judge the eyes' size and the lash lines there.

Eyes are the most important shapes on the model. Make them large - each about
a fifth of the face width, as tall as they are wide or taller - and set them on
or slightly below the head's horizontal centre line. Layer each eye, back to
front:

- the white: an ellipse;
- the iris: a slightly smaller ellipse with a gradient, `"color"` light at the
  bottom and `"to"` dark at the top;
- the pupil: a dark ellipse;
- highlights: one large white ellipse in an upper corner, one small one opposite;
- the upper lash line: a thick stroke hugging the top edge of the white, thinner
  at the inner corner, thicker over the iris, with a short flick past the outer
  corner. It is an arch whose highest point is over the iris; it never cuts
  across the iris. A lash line floating above the eye reads as an angry brow,
  one across the iris as a half-closed, sleepy or annoyed eye, and one sloping
  steeply down to the inner corner as a frown;
- a faint thin lower lash line, if the reference shows one.

Add soft blush ellipses (`"soft"` around 0.04, `"alpha"` around 0.5) under the
eyes, a tiny mouth stroke, and brows only where the bangs leave them visible.
Mirror the second eye by mirroring x around 0.5. Use the reference's eye colour
and shape, and check the face in the front preview at full size.

```python
def eye(u, s):  # u: eye centre across the image; s: 1 for the left eye, -1 mirrored
    return [
        {"ellipse": (u, 0.42, 0.1, 0.12), "color": "#fbfafa"},
        {"ellipse": (u, 0.41, 0.088, 0.115), "color": "#8a8590", "to": "#141418"},
        {"ellipse": (u, 0.43, 0.045, 0.065), "color": "#0c0c0e"},
        {"ellipse": (u - 0.03 * s, 0.47, 0.03, 0.036), "color": "#ffffff"},
        {"ellipse": (u + 0.035 * s, 0.37, 0.013, 0.013), "color": "#ffffff"},
        {"stroke": [(u - 0.105 * s, 0.44), (u - 0.07 * s, 0.505), (u, 0.53),
                    (u + 0.07 * s, 0.515), (u + 0.11 * s, 0.47)],
         "width": [0.01, 0.026, 0.03, 0.028, 0.012], "color": "#151517"},
        {"stroke": [(u + 0.1 * s, 0.48), (u + 0.14 * s, 0.505)], "width": [0.016, 0.004],
         "color": "#151517"},
    ]
face = catkit_paint_surface(head, size=512)
face.decal([
    {"ellipse": (0.27, 0.31, 0.075, 0.035), "color": "#f5a1ad", "alpha": 0.55, "soft": 0.05},
    {"ellipse": (0.73, 0.31, 0.075, 0.035), "color": "#f5a1ad", "alpha": 0.55, "soft": 0.05},
    *eye(0.31, 1), *eye(0.69, -1),
    {"stroke": [(0.475, 0.235), (0.5, 0.228), (0.525, 0.235)], "width": 0.007, "color": "#9a5560"},
], rect=(cx - r, cx + r, cz - r, cz + r), axis="-Y", label="face")
face.save()
```

These numbers suit a head whose front fills the rect; shift `0.42` (the eye
line) and the sizes to match the reference.

If the face must blink or talk, load `facial-expressions` once it is painted: it adds
lids and mouths as patches over this paint, using these same coordinates.

## Hair: masses, not strands

Hair is the hardest part and the one people notice. Thin separate strands read
as noodles, round tubes as sausages or braids, gaps between locks show the head
and body through, and fusing everything into one remeshed blob loses the
grooves and waves. Good stylized hair is big overlapping chunks: a scalp cap so
no skin shows, a volume filling the long hair behind, two layers of thick wavy
chunks that radiate from the crown over the scalp and fall in S-waves to
pointed, curling tips, locks framing the face, and pointed bangs.

Start with `catkit_hair`, which builds all of that around the head:

```python
hair = catkit_hair("Hair", head_center, head_radius, length, wave=0.6, flare=0.35,
                   clumps=16, bangs=7, bang_length=0.85, front_locks=1, part=0.0,
                   seed=0, material=hair_material)
```

`length` is how far the longest hair falls below the crown, measured from the
sheet (hip-length hair on a three-head chibi is about two head heights).
`wave` 0 is straight and 1 strongly wavy; `flare` widens the ends. `bangs` sets
how many locks cover the forehead, and `bang_length` how far they reach toward
the eyes: 1 ends them at the top of large stylized eyes. Under about 1.6 head
radii of length there is no back volume, for short hair. It returns the parts,
named by role, so later steps can adjust or replace them.

Then tune it to the reference instead of rebuilding it: change the parameters,
move or remove parts, and add locks the sheet shows with `catkit_sweep` (an
ahoge, a lock crossing between the eyes, a side braid). Keep any added lock
wide and flattened with its wide side facing outward (`up` set to the outward
direction), tapered to a point, and overlapping its neighbours. Bangs end at or
just above the top of the eyes: a thin lock may cross between them, but the
irises and upper lash lines stay fully visible, since the eyes carry the
character. Check the hair from the side: long hair falls close to the back,
about a head's depth behind it, not out like a cape.

Give the hair a slightly lighter or darker colour than the volume where it
helps the clumps read, and a satin roughness around 0.4-0.5. White hair needs a
cool grey or lavender tint in its shading, or it reads as plastic; the
`fibre` surface along the clumps adds strand direction.

## Outfit

- **Fitted tops and bodices**: lathe them with `catkit_profile_mesh` around the
  torso a little outside the body, or shape a subdivided cage. A collar is a
  short band; a zip or seam is a thin sweep along the front.
- **Pleated skirts**: a cylinder flared toward the hem, with its radius
  alternating in and out every few degrees (the pleats), a Solidify modifier
  for thickness and a slightly irregular hem. Count the pleats on the sheet.
- **Sleeves, cuffs and leg warmers**: open `catkit_sweep` tubes around the limb
  with `caps=("open", "open")` and a Solidify modifier, wider at a flared end.
- **Belts, straps and bands**: closed flat sweeps (`closed=True`, thickness a
  third of the width) around the body. Buckles and frames are closed thin
  sweeps through four corner points.
- **Boots and shoes**: the reference's silhouette matters more than detail:
  chunky platform soles are a separate rounded slab, the toe is rounded and
  wider than the ankle, the shaft follows the leg. Add laces as short sweeps
  crossing the front, and straps with buckles where the sheet shows them.

Use `catkit_detail_material` with `fabric` for cloth and `leather` for boots
and belts. Black clothing needs a little value variation and sheen, or it
becomes a hole in the image: use a very dark grey, not pure black.

## Accessories and markings

- **Glasses**: closed `catkit_sweep` loops through the rounded corners of each
  lens frame, a bridge and temple arms to the ears, a little in front of the
  face, sized from the sheet - often wider than the eyes.
- **Animal ears**: a flattened rounded cone with an inner coloured shape set
  slightly into it; place them where the sheet does, usually on the top sides
  of the head.
- **Bows and ribbons**: each loop a closed flat sweep; the knot a small squashed
  sphere; tails flat sweeps with a cut end.
- **Tails**: one tapered sweep through the curl's points, thick and round, with
  the `fibre` surface for fur.
- **Tattoos, emblems and prints**: paint them onto the part with
  `catkit_paint_surface(part).decal(shapes, rect, axis)` from the side they
  face; stripes and seams that wrap around a part are `line` masks.

## Check the result

Look at the front, side and back previews beside the sheet's panels and the
close views of the face. Typical defects: a small or deep-set face, eyes too
small or too high, eyes hidden under bangs or cut by their lash lines, lash
lines above the eyes, hair with gaps or tube-shaped
locks, hair sticking out far behind like a cape, skin showing through the
scalp, stick limbs, clothes cutting through the body, and floating glasses or
ears. Fix them before marking the character ready.

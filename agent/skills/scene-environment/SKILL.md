---
name: scene-environment
description: Build and refine an atmospheric CatKit playground environment with terrain, water, lighting, fog, postprocessing or particles. Use for environment hero scenes and dioramas; load stage-demo-scene for model placement, camera and final captures.
---

# Build a scene environment

Use this with `stage-demo-scene` when the setting helps sell the models. Choose
one focal asset, a coherent time of day and a camera angle before adding effects.
Build a place with authored forms. Terrain, fog, light and blur give those forms
depth; they do not supply a path, grass, foliage or a convincing building (build
grass and foliage as models with the `foliage` skill). Adapt
the values below to the pack and inspect the actual result. A catalog view
usually needs plain ground, even light and sharp assets.

Start with `pack_context` and `playground_context`: inspect the rendered pixels,
scene IDs, camera and loaded bounds. `arrange_playground` writes changes but does
not return an image. After terrain or floor-standing model changes, call
`ground_playground` with the instance IDs that belong on the solid surface; it
saves Y corrections and returns a live image. Exclude floating, stacked or
waterborne objects. Then use `set_playground_camera` if the frame needs work.
Inspect the latest image before adding another layer. Finish with
`capture_playground` at the intended output size and review the saved image;
its aspect ratio can change cropping and overlap.

All positions are Y-up; X/Z form the ground and rotations use radians. Terrain
and water centers are `[X,Z]`; width is X, depth is Z. `frameAll` includes the
finite environment, while `frameObjectIds` fits scene instances. Place models
from loaded world bounds. Do not place hilltop props at Y=0: after arranging
them, use `ground_playground` on their IDs and inspect its image. `hillHeight`
is only a maximum setting, not the surface height at a prop. Re-ground after
changing terrain, rotation or scale. Keep each cluster (a stall and its crates,
a camp and its fire) in a named group with `arrange_playground` `groups`, so it
can be moved or turned as a unit while the composition is tuned.

## Immersive outdoor starting recipe

Start with the subject and its immediate activity, then place a path or stepping
stones that leads into it. Use a few grass or flower clumps near the camera
edges, fuller foliage near the hero, and quieter tree or roof silhouettes
behind it. Build missing scenery as models using the normal asset workflow.
Leave useful gaps so the hero and its signs or faces stay legible. The close,
middle and distant layers should read before depth of field is enabled.

Try `terrain` as a broad rectangle with `width: 16`, `depth: 12`,
`thickness: 0.4`, `center: [0,0]`, muted `topColor`/`sideColor`,
`hillHeight: 0.35`, `hillScale: 5`, `hillSeed: 7`. Scale its footprint to the
actual model bounds and keep the base edge outside the hero camera when
building a continuous world. Use a visible disc edge only for a deliberate
diorama. Ground the hero and supporting floor props with `ground_playground`.
Keep `hillHeight: 0` when exact alignment matters more than terrain texture.

For `environment`, take the sky, sun and fill colours from the place and time of
day in the pack's style. The recipes below are starting points for one time of
day each; shift them toward the place.

For a **hazy afternoon**, try `skyTopColor: "#89abc1"`,
`skyHorizonColor: "#eee3c8"`, `sunColor: "#ffe3bd"`,
`ambientSkyColor: "#c5d7df"`, `ambientGroundColor: "#b9a994"`,
`sunAzimuth: 40`, `sunElevation: 35`, `sunIntensity: 2`,
`ambientIntensity: 1.2`, `exposure: 1`, `shadowSoftness: 1.3`.
Sun angles are degrees; azimuth 0 lights from +Z and 90 from +X. If the
frame has depth, set `fogColor` near the horizon and start `fogDensity: 0.012`.
Confirm the hero keeps a clear silhouette. Let cool sky and fill establish the
world before warming every light source.

For a **cool morning**, try a blue sky
`#82b9dd`, pale blue horizon `#d7e8ee`, nearly neutral sun `#edf5ff`, cool
sky fill `#c0daf1`, and fog `#c7dfe8`. Start sun elevation around 25 degrees
and intensity 1.8–2.2, ambient around 1.2. Keep lantern warmth local and subdued.
Judge the captured pixels rather than assuming a lower sun means morning; an
amber sun and beige ground bounce still read as afternoon. Quiet, broad foliage
masses help preserve readable shapes against a light misty background.

For a **bright cartoon morning**, start with no fog, a saturated blue sky,
neutral sun, generous cool fill and restrained contrast. Mist is optional;
"morning" does not imply haze. Keep broad ground colors lively without washing
out the hero. Set sky colors explicitly when blue is part of the brief. Repeating
a background or lighting preset resets its custom overrides, even when the preset
name stays the same; omit unchanged presets in later patches. Look at the saved
capture before calling it bright or blue.

For a **painted sky**, add `clouds` (0–1) to an environment with sky colors.
Clouds take the sun's tint on the side facing it and the sky's colour in shade,
so a low warm sun makes a sunset sky: try `sunElevation: 7`,
`sunColor: "#ffb07a"`, `skyTopColor: "#2e4a6b"`,
`skyHorizonColor: "#f2a27c"`, `clouds: 0.6`. Around 0.3–0.5 reads as fair
weather; `cloudSeed` picks another arrangement. For night, add `stars: 0.8`
with a dark zenith and a pale blue sun as the moon. Water reflects the sky, so
a low camera over water shows it twice. Clouds only show when the camera sees
sky; keep the hero readable against them.

For a lantern, add a `point` light at its actual opening, just outside opaque
glass or metal. Start with a persistent UUID, `name: "Lantern"`,
`color: "#ffba70"`, `intensity: 12`, `distance: 6`, `decay: 2`,
`castShadow: false`; set `position` from the placed lantern's world bounds.
Lower `ambientIntensity` modestly if the warm pool is invisible. The local
light illuminates nearby geometry but does not create a visible flame: give
the lamp model an emissive surface as well. `lights` replaces the whole array,
so include existing IDs when editing a light. Use several pools only where
the scene has actual lamps; avoid washing the entire setting orange.

For a shore or pool, use bounded `water`: shape `rectangle` or `disc`,
width/depth/center, a deliberate `level`, color and `opacity` around 0.75.
Inspect the reflection and water edge from the final camera. Keep the surface
from covering the model's base.

## HDRI or a generated mood

Generated lighting (moods, `sky*`, `clouds`, `stars`, fog) is the default. It
matches the pack's flat or painted style, keeps every value editable and costs
nothing. Use an HDRI when the brief wants realistic light: product shots of
metal, glass or gloss, which need something real to reflect, or a photographic
backdrop. A stylized diorama usually reads better with a painted sky.

`playground_context` lists the pack's HDRIs in `hdris`, each with the sun found
in it. Light a scene with one through `arrange_playground`:
`environment: { hdri: { path } }`. For a new one, search and download it with
`polyhaven_search` and `polyhaven_download` (`type: "hdris"`, see `polyhaven`) and
pass the returned path as `hdriFile: { path }`; CatKit copies it into the pack, so
releases and backups carry it, and records its Poly Haven provenance. For a file from
elsewhere, add `provenance` (author, licence, page URL) when you know it. Prefer 1K
to 2K for light, 4K for a large backdrop; over 64 MB is refused.

A new HDRI moves the scene's sun onto the map's own sun, `rotation` (degrees
around Y) turns the sun with the map, and `intensity` (1 by default, already the
default brightness) scales the map's light, backdrop and sun together; the tool
returns the sun it set. The sun stays a separate light because only it casts sharp
shadows, so `sunIntensity` and `shadowSoftness` still fine-tune it afterwards. For
an overcast map (no `sun`), lower `sunIntensity` towards 0.5 and raise
`shadowSoftness`. Tune `exposure` last. `background: false` keeps the generated sky and uses the HDRI
only for light and reflections, `blur` softens the visible backdrop, and
`modelView: true` lights the Model view too (off, so models are judged on the
neutral stage). `hdri` merges; `hdri: null` removes it and keeps the sun where it
is. Fog and the floor stay, so set `groundColor` to the map's ground. Turn the map
until the sun lights the hero's front three-quarters and check the capture.

## Effects after composition

Once geometry and lighting read, try `postprocessing` with `enabled: true`,
`ambientOcclusion: 0.5`, `aoRadius: 0.25`, `bloomStrength: 0.18`,
`bloomThreshold: 1.1`, `bloomRadius: 0.4`, `vignette: 0.12`,
`saturation: 1`, `contrast: 1.03`. Bloom needs bright surfaces to matter.
For an immersive hero with clear depth layers, set `aperture: 0.22` and
`maxBlur: 10`, then use `set_playground_camera` with `focusObjectId` for the
hero instance to set the focus distance from its loaded bounds. Check that
the hero stays sharp and distance softens without hiding the scene. Disable
`depthOfField` for asset catalogs or when important objects span the depth.

Add one emitter only when it suits the setting. Pick `fireflies`, `dust`,
`embers` or `snow`; supply a persistent UUID, name, center `[X,Y,Z]`, bounds
`[width,height,depth]`, count, color, size, speed and seed. A firefly starting
point is center `[0,2,0]`, bounds `[5,3,4]`, count 55, color `"#ffdc79"`,
size 0.08, speed 0.45 and seed 7. Fit the volume to the visible space around
the hero. If the scene feels noisy, remove an effect before adding another.

Diagnose from pixels. Fix the largest defect first: silhouette and framing,
floating or buried props, light balance, then effects. If fog hides the hero,
reduce density. If highlights wash out, lower exposure or bloom. If ambient
occlusion darkens seams, reduce it. If particles cross a face or label, move or
narrow their volume. A successful mutation or bounds report does not prove the
scene looks right. Never claim visual review before the image arrives.

`environment` and `postprocessing` overrides merge; `null` resets each.
`terrain`, `water`, `lights` and `particles` replace their previous value;
`null` removes the feature. To edit one light or emitter, include all to keep.

## Portable particle effects

For smoke, sparks, fire or trails that ship with a pack, use save_effects and preview_effects. Kinds give shape, colors, life and radius. Effects list emitters. Keep a moving head local and its ribbon in world space. Preview with mount moving for trails, or speed in m/s for a fast mount, and check light and dark at the intended distance. Read a starter's mount line with read_effects for the size that suits a person, a vehicle or something 100 m long. Place the saved effect with arrange_playground effects, at a position in metres or attached to a named socket.

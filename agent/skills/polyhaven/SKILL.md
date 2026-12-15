---
name: polyhaven
description: "Use Poly Haven's free CC0 photo-scanned PBR textures, HDRI skies and realistic 3D models: search, download, put a texture on Blender geometry with catkit_polyhaven_material, or import a model with polyhaven_import_model. Use when the brief calls for realistic, photographic or scanned surfaces, a realistic sky or a realistic prop that exists as a scan; not for palette low-poly, voxel, PS1 or painted looks unless the user asks."
---

# Poly Haven

`polyhaven_search`, `polyhaven_download` and `polyhaven_import_model` give you CC0
scans from polyhaven.com (free, no key, no credit required): textures, HDRI skies and
models. The assets are photographs of real surfaces and objects: they suit realistic
or semi-realistic assets and clash with a flat palette look.

## Use it, or not

Use it when the brief or pack style asks for realism, PBR or scanned surfaces, or
a surface that procedural detail cannot fake: weathered stone, cobblestones, brick,
bark, concrete, rusted metal, plaster, real wood grain, ground and terrain.

Do not use it for palette low-poly (`stylized-low-poly`), voxel, PS1 or painted
low-poly work, or when the pack's palette decides colour: a photo texture breaks
the palette's shared atlas and a family's consistency. `polished-stylized` has its
own tiling detail (`catkit_detail_material`), which keeps the palette. Use Poly
Haven there only when the user asks for photo surfaces. If the pack style is
unclear, check `pack_context` first.

## Workflow

1. `polyhaven_search` with `type: "textures"` and a few keywords, optionally a
   category (`wood`, `rock`, `floor`, `brick`, `metal`…). Look at the previews, not
   only the names. Results give `sizeMeters`, the real-world size of one repeat.
2. `polyhaven_download` `type: "textures"`, the id, and a resolution. Default `1k`.
   It saves colour, an OpenGL normal map and the packed AO/roughness/metal map in
   CatKit's cache and fetches them once; later calls are instant.
3. In `blender_create_model` or `blender_refine_model` code:

   ```python
   catkit_detail_uvs(obj)                      # UVs in metres, in the CatKitDetail layer
   obj.data.materials.append(catkit_polyhaven_material("wood_planks", resolution="1k"))
   ```

   `catkit_polyhaven_material(asset_id, tile=None, resolution=None,
normal_strength=1.0, size=None)` builds a Principled material: sRGB colour, Non-Color data
   maps, an OpenGL normal (a DirectX one is flipped), roughness and metal from the
   packed map, occlusion exported as glTF `occlusionTexture`. It needs the
   download first and never fetches anything itself. Pass the `resolution` you
   downloaded; once a texture is cached at two sizes, leaving it out is an error. The same arguments return the
   same material, so reuse it across parts. The job's report and the revision
   record the asset id, URL, authors and CC0 licence.

The material uses the `CatKitDetail` UVs, so call `catkit_detail_uvs(obj)` on each
mesh after its final shape, scale and modifiers. A mesh without them shows one
stretched texel.

## Models: ready-made, or build

`polyhaven_search` with `type: "models"` finds photo-scanned props (about 500, mostly
furniture, containers, plants, rocks, tools, signs). `polyhaven_import_model` brings one
into a pack as a new selected revision, the way an imported GLB arrives, and records
its id, name, URL, authors and CC0 licence under `polyhaven` on the revision.

Import a model when:

- the brief or pack style is realistic and the object is one Poly Haven already has:
  a barrel, a wooden crate, an armchair, a fern, a boulder. A scan beats an hour of
  modelling and its texture detail;
- the user names a Poly Haven model or asks for a ready-made or scanned one;
- it is a reference or background prop in a realistic scene, not a hero asset that
  must match a bespoke design.

Build it in Blender (or with Tripo) instead when:

- the pack is palette low-poly, voxel, PS1 or painted: a photo-scan breaks the
  palette and the family's consistency, and cannot be restyled cheaply. Only import
  one there when the user asks, then restyle or treat it as reference;
- the object is specific (a particular character, a branded prop, a design the brief
  describes in detail), or no scan fits after looking at the previews;
- the triangle budget is tight. Scans range from a few hundred triangles (a sign, a
  shelf) to tens of thousands; `polycount` in the results is the full-detail count, and
  the import reports `exported.triangles` and the budget check. Reduce a heavy one with a
  `blender_refine_model` decimate, or choose another.

Workflow:

1. `polyhaven_search` `type: "models"` with a few keywords and optionally a category
   (`furniture`, `containers`, `plants`, `rocks`…). Look at the previews; `dimensionsMeters`
   (width, depth, height) and `polycount` tell you the size and cost before downloading.
2. `polyhaven_import_model` with the pack, `modelId` (a model to give a new revision, or
   null with a `name` for a new model), the id and `resolution` (default `1k`). It
   downloads the glTF with its `.bin` and textures once (shared cache), has Blender
   convert them to one GLB with the textures embedded, and returns the exported
   size, `checks` and a render.
3. Treat the result as a starting point: check scale against the brief, the pivot (usually
   at the base; `checks` flags it when not), triangle count and the texture, then fix it with
   `blender_refine_model` code on that revision. The Poly Haven provenance carries over to
   refinements.

Texture resolution goes into the GLB: `1k` for a prop, `2k` for a hero prop seen up
close, never above `4k`. A 4k set is several times a 1k one (a wooden crate: 2.3 MB at 1k, 8 MB at 2k, 32 MB at 4k). Use `polyhaven_download`
with `type: "models"` only to prefetch; the import downloads for itself.

## Scale tiling for the game's viewing distance

`tile` is metres per repeat. The default is the scan's real size (1 to 3 m), which
is right for a surface seen up close at human scale: a crate, a floor, a wall.

- Close-up props: keep the default or a little larger. A plank 15 cm wide on a
  crate reads correctly at the real size.
- Large surfaces seen from far away (ground, a cliff, a long wall): raise `tile` to
  2 to 4 times the real size so texels stay sized for the camera, and so repeats
  are not visible as a grid. Pair two different textures on big ground rather than
  one tile repeated.
- Small props with a big scan (a 3 m rock scan on a 20 cm stone): lower `tile`
  to the prop's size, not below about a fifth of the scan's, or the pattern shows
  as noise.
- Judge it in the exported preview from the camera the game uses. Obvious
  repetition or mushy detail is a `tile` or a texture choice problem.

## Keep the GLB small

Each material embeds three JPEGs (colour, normal, packed roughness/AO/metal): a 1k
set is about 1.5 to 3 MB, 2k about four times that. A GLB that carries one is
usually 2 to 4 MB.

- Use `1k` unless one surface fills the screen. Never go above `4k`.
- Poly Haven's smallest download is 1k. For a prop seen at game distance, pass
  `size=512` (or `256` for a small one): the maps shrink in the job, and a wood
  planks set drops from 1.6 MB to about 70 KB at 512 and 25 KB at 256 with no
  visible loss at that distance.
- Keep a model to one to three Poly Haven materials, and reuse a material across
  parts instead of loading another that is nearly the same.
- Give small parts (handles, trim) a plain Principled colour rather than a scan.
- A pack of many models should share a few scans; each GLB embeds its own copy.

## HDRI skies

`polyhaven_download` with `type: "hdris"` returns the cached file's `path` (an
equirectangular `.hdr`, `.exr` only if that is all there is) and its metadata. To light a
playground scene with it, pass that path to `arrange_playground` as
`hdriFile: { path }`; CatKit copies the file into the pack (so releases and backups
carry it) and records its name, authors, CC0 licence and page from the download. Then
adjust `environment.hdri { rotation, intensity, background, blur }`; load
`scene-environment` for when an HDRI suits a scene better than a generated mood. Search
HDRIs with `type: "hdris"`; categories include `outdoor`, `indoor`, `sunrise-sunset` and
`clear`. 1k to 2k is plenty for lighting; 4k only when the backdrop shows large.

## Tell the user where it came from

When you use or show a Poly Haven asset, say so in a short line ("surface from Poly
Haven, CC0, by Amal Kumar"; "model from Poly Haven, CC0, by Fran Calvente"). Downloads need no attribution; CatKit's API terms ask
that it is clear where shown content comes from.

## Avoid

- Do not download several candidates to compare: search previews first, then fetch one.
- Do not import a scan into a palette low-poly, voxel, PS1 or painted pack unprompted.
- Do not assume a name matches the scan: look at the preview.
- Do not use displacement or height maps: CatKit's helper does not load them, and
  baked normals carry the detail.

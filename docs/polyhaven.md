# Poly Haven

CatKit's agent can search, download and import [Poly Haven](https://polyhaven.com) textures,
HDRIs and models. Poly Haven publishes them under CC0, and its public API is free to use.

## Terms

Sources: the [API terms](https://github.com/Poly-Haven/Public-API/blob/master/ToS.md),
the [API page](https://polyhaven.com/our-api), the [licence](https://polyhaven.com/license)
and the [OpenAPI spec](https://api.polyhaven.com/api-docs/swagger.json).

- **Licence of the assets:** "Our assets are all licensed as CC0, which is effectively Public
  Domain even in jurisdictions that do not support the Public Domain." "You can use our assets
  for any purpose, including commercial work." "You do not need to give credit or attribution
  when using them (although it is appreciated)."
- **Identify the app:** "All requests to the API require a unique User-Agent header, such as
  your application name, so that we may track your usage." CatKit sends
  `CatKit/1.0 (3D asset studio)`.
- **App and commercial use:** ToS 2.1, "The API is free to access and use by anyone ... for any
  purpose, including commercial use, at no charge."
- **Say where content comes from:** ToS 2.5, "if you use the live API inside your software ...
  to surface Poly Haven content, you must make it clear to your users where that content
  comes from." Every tool result carries a `source` line naming Poly Haven, the skill tells
  the agent to name it in chat, and the version panel shows "Poly Haven (CC0): …" for a
  revision that uses a texture or is an imported model.
- **Rate limits:** no numeric limit is documented; `/search` answers 429 with `Retry-After`,
  which the client honours once. ToS 2.6 forbids activity that "disrupts, interferes with, or
  degrades the performance of the API". CatKit makes one request per search, caches the asset
  list for a day, and downloads each file once.
- **Not scraping:** the website's terms forbid scraping the site; CatKit uses only the API
  and its `cdn.polyhaven.com` thumbnail and `dl.polyhaven.org` file URLs.
- **Stability:** "The API is provided on an 'as available' basis" and may change without
  notice, so the client reads only `info`, `files`, `assets` and `search`.

## What it does

- `polyhaven_search` (`type`: `textures`, `hdris` or `models`, `query`, `category`) ranks with Poly
  Haven's semantic `/search` and falls back to keywords over the cached `/assets` list. Results
  carry the id, name, category, tags, authors, the real-world size of one repeat in metres and a
  preview image the agent looks at. A model also carries its triangle count (`polycount`) and
  its extent in metres (`dimensionsMeters`: width, depth, height).
- `polyhaven_download` fetches into the cache, checking each file's size and MD5.
- `polyhaven_import_model` downloads a model if needed and saves it into a pack. See
  [Models](#models).
- `catkit_polyhaven_material(asset_id, tile=None, resolution=None, normal_strength=1.0)` in
  Blender job code builds a Principled material from a cached texture. It lives in
  `scripts/blender_polyhaven.py`. A job never touches the network.

## Cache

`<userData>/polyhaven/` beside `packs-data/` (`.catkit-data/polyhaven/` in development;
`CATKIT_POLYHAVEN_DIR` overrides it). All packs share it.

```
index/textures.json, index/hdris.json          the asset list, refreshed after a day
textures/<id>/<res>/diffuse.jpg normal.jpg arm.jpg asset.json
hdris/<id>/<res>/<id>_<res>.hdr asset.json
models/<id>/<res>/<id>_<res>.gltf <id>.bin textures/*.jpg asset.json
```

`asset.json` is written last, so a folder that has it is complete. A texture's `arm.jpg` is
AO (R), roughness (G) and metal (B), the glTF packing. Without an `arm` map the client fetches
`rough`, `ao` and `metal` instead. A texture without an OpenGL normal map gets its DirectX one,
marked `normalFormat: "dx"`, and the helper flips its green channel.

## In the GLB

The material has three images: colour (sRGB), normal and the packed map. Occlusion goes
through the `glTF Material Output` group so the exporter writes `occlusionTexture`, and it
shares one texture with `metallicRoughnessTexture`. The tile is a Mapping node, exported as
`KHR_texture_transform`. The images are embedded JPEGs, not re-encoded. Blender's exporter logs
"More than one shader node tex image used for a texture" for roughness plus metal from one
image; the GLB is correct. `gltf-validator` reports tangent-space warnings, as it does for
`catkit_detail_material`. A 1k set is 1.5 to 3 MB. `size=512` shrinks the maps in the job
(Poly Haven's smallest download is 1k), renormalizing the normal map, and the images stay
JPEG: `wood_planks` exports at 1.6 MB full size, 71 KB at 512 and 25 KB at 256.

## Provenance

A revision records `polyhaven: [{ id, name, type, url, authors, license: "CC0-1.0",
resolution }]` for each texture its materials used: the job reports them, and
`blender_create_model` and `blender_refine_model` save them. A refinement on the saved scene
keeps its parent's. They travel with the pack's data and show in the model's version panel.

## HDRIs

`polyhaven_download` with `type: "hdris"` returns the file's absolute `path`, `format`
(`hdr`, or `exr` if only that exists), `resolution`, `bytes`, `id`, `name`, `url`, `authors`,
`license`, `category`, `tags` and `downloadedAt`. The same record is in `asset.json` beside the
file. `arrange_playground`'s `hdriFile: { path }` lights a scene with it: the file is copied
into the pack's `environments/` folder, so releases, backups and archives carry it, and the
pack's HDRI entry keeps the asset record (`polyhaven`) and its provenance (authors, CC0-1.0,
page) from `asset.json`. A file you import from the cache folder in the HDRI section gets the
same record.

## Models

`polyhaven_download` with `type: "models"` reads `/files/<id>`, takes the `gltf` entry of the
chosen resolution (`1k` default, `2k`, `4k`) and downloads the `.gltf` and every file of its
`include` list (the `.bin` and the textures) into `models/<id>/<res>/`, each checked for size
and MD5, `asset.json` last. The resolution is that of the textures; the geometry is the same.
Names in `include` must stay inside the folder, ids may have capitals (`ArmChair_01`), and a
model over 300 MB at the chosen resolution is refused. `asset.json` holds the same fields as an
HDRI's (id, name, URL, authors, licence, category, tags) plus `polycount` and the file list.

`polyhaven_import_model` (`packId`, `modelId` or `name`, `id`, `resolution`) then has headless
Blender convert the `.gltf` to one GLB, the way an FBX import is converted
(`scripts/blender_convert.py` reads a `.gltf` with the files beside it and embeds the textures),
and saves it with `addRevision` as an `import` revision of the model, selected, with the note
"Poly Haven <name> · <res> · CC0". The result carries the exported size, the automatic checks
and a Blender render, as a Tripo result does. Poly Haven's models stand on the ground and are in
metres, so nothing else is changed; the checks flag a pivot or scale that is off.

The revision's `polyhaven` is `[{ id, name, type: "models", url, authors, license: "CC0-1.0",
resolution }]`, the record a texture gets. A refinement keeps its parent's (a refinement on the
saved scene merges it with the textures its job reports), and the version panel shows
"Poly Haven (CC0): Wet Floor Sign 01 by Fran Calvente".

Poly Haven's models are photo-scans with realistic PBR textures, 200 to 100,000 triangles. They
suit realistic packs, not palette low-poly, PS1, voxel or painted ones; the `polyhaven` skill
says when to import one and when to build.

## Not built

Displacement maps, and the `.blend`, FBX and USD files of a model, are not fetched.

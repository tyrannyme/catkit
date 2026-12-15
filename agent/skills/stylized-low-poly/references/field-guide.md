# Illustrated geometry studies

At runtime use `read_asset_study` with one topic below. It delivers the same
notes and actual rendered sheet as vision input, without needing filesystem
access or loading every image into the conversation.

| Topic     | Geometry                                                | Surface                           | Read/view locally                                                                                                        |
| --------- | ------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `cart`    | 608 triangles, 940 glTF position entries                | 1 material, 512² color-ramp image | [Notes](../../../../fixtures/studies/cart.md), [sheet](../../../../fixtures/studies/cart-sheet.png)                      |
| `chair`   | 170 triangles, 230 glTF position entries                | 1 plain material                  | [Notes](../../../../fixtures/studies/chair.md), [sheet](../../../../fixtures/studies/chair-sheet.png)                    |
| `tree`    | 62 triangles, 120 unique glTF position-accessor entries | 2 plain materials                 | [Notes](../../../../fixtures/studies/tree.md), [sheet](../../../../fixtures/studies/tree-sheet.png)                      |
| `palette` | UV color sampling and reusable profile construction     | Packed image workflow             | [Helper API](../../../../fixtures/studies/palette.md), [actual cart map](../../../../fixtures/studies/palette-sheet.png) |

The sheets pair original-material shading, clay with actual imported triangle
edges, and 96px/48px-tall downsampled renders. Fixed orthographic views isolate
shape and surface choices; they are not game-engine performance measurements.
Use your project's real camera and lighting for final decisions.

These are three unmodified original GLBs from Kenney's local CC0 packs, with the
cart's external texture. Their [provenance manifest](../../../../fixtures/studies/provenance.json)
records source paths, hashes and licenses. Each original License.txt is retained
beside its model. No entire pack or model collection was copied.

[Measurements](../../../../fixtures/studies/measurements.json) are reproducible:
run `scripts/render_asset_studies.py` in a fresh headless Blender, then
`scripts/compose_asset_studies.py` with installed Pillow/fontconfig. Rendering
never contacts an open Blender. The sheets and notes are authored
CatKit study resources; the underlying models/textures are credited to Kenney.

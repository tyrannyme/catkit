# Light models: phones, crowds and things a few centimetres long

## For a phone, or hundreds on screen

What costs time is draws, then textures, then triangles. `model_complexity` counts all three for a
model: `primitivePasses` is the draws, `images` the textures, `heaviestParts` where the triangles
are.

- **Write the limit down first.** Give each model a `triangleBudget` in its plan: around 100 to 500
  for what appears by the dozen, 500 to 1,500 for a prop, 2,000 to 5,000 for a character or a
  vehicle. Every build is then held to it. What the person or their engine asks for comes first.
- **One colour texture for the whole pack.** `catkit_make_palette()` gives every model the same
  small atlas and one material. A street lamp made that way, of four plain cylinders with six sides,
  is 80 triangles and a 10 KB GLB, 400 bytes of it texture.
- **Or no texture at all.** Vertex colours survive every export: a Color Attribute node into Base
  Color, and paint the mesh's corners. But they show only in an engine material that reads them, and
  Godot leaves some white until that is switched on, so the atlas is less trouble for whoever uses
  the pack.
- **One object for each part that moves**, and the rest joined: a part is a draw of its own.
- **Spend triangles on the outline.** Nothing under a pixel or two on screen needs geometry: paint
  it or leave it out. Leave out faces nobody sees, such as the underside of a fixed prop.
- **Count the round things.** Cylinders: `vertices=6` or 8. `catkit_sweep`: `sides=5` or 6, and
  `samples=2` where it runs straight. `catkit_profile_mesh`: `segments=8`. `catkit_soften`:
  `segments=1`, and only on edges that show; a bevel multiplies a box's 12 triangles.
- **Flat colour needs no painted texture.** Where you do paint, 256 or 512 pixels are enough for a
  prop that fills a quarter of a phone's screen. `read_textures` shows each texture by itself with
  its size, and writes them where you say with `to`.

Look at it as it will be seen: `blender_inspect_model { view: "wireframe" }` shows where the
triangles went, the thumbnail in `view: "review"` shows whether it still reads when small, and a
scene with the camera at the game's distance settles it.

## Things a few centimetres long

Rings, coins, keys, game pieces: model them at their real size, in metres. A ring is 0.021 across.
An engine that wants them larger can scale them, and beside other models the size is right.

- Declare the size in the plan, such as `acceptance: { size: { height: 0.024 } }`. It is measured
  on every build, and the pack check then takes the size as meant.
- Every length in a script is in metres, defaults included, so pass them all: a bevel of 0.0004 on a
  stone of 0.005. `catkit_soften` works well at 5 to 15% of the thinnest side.
- Blender's own operators add a cube 2 m wide unless told otherwise: `size=0.005`.
- Keep parts that touch 0.0001 or more into each other, and surfaces that lie on others at least
  0.0002 above, or they flicker.
- A scene's floor lies 2 cm below zero. Stand small things on it with `ground_playground`, and bring
  the camera to them with `set_playground_camera { frameAll: true }`.

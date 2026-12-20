# Scenes and releases: models together, the store ZIP, exports and backups

## Scenes

A pack starts with one scene. Put the models in it as soon as there are a few: a picture of them
together shows sizes, colours and styles that don't match.

- `arrange_playground { additions: [{"modelId":"Crate","position":[0,0,0]},{"modelId":"Shelf","position":[1.5,0,0]}] }`
  places models, as many as you like at once. It also moves, groups, aligns and lights them, and
  adds ground and water. Scenes are Y-up, in metres, with rotations in radians, unlike Blender.
  To lay a scene out anew, send `clear: true` with the new `additions`; its light and ground stay.
- `ground_playground` stands things on what is below them, and `set_playground_camera { frameAll: true }`
  puts everything in view.
- `set_playground_camera { shot: {"name":"Gate","width":1920,"height":1080} }` saves a camera with its
  picture size under a name, beside the scene's own camera. With `position`, `target` or a framing it
  saves that view, and `remove: true` in `shot` deletes it. A release's scene JSON lists them.
- `capture_playground` takes the picture and saves it in the pack, and in a file with `to`. It also
  traces the light, which the quick looks of the other calls leave out. With `shot: "Gate"` it looks
  through that one. `guide { topic: "blender" }` says how a shot becomes the view every build is shown in.
- `film` in a shot makes it a short film, for a store page or a post:
  `set_playground_camera { shot: {"name":"Turn","width":1280,"height":720,"film":{"seconds":4,"loop":true,"orbit":360}} }`.
  Instead of `orbit`, `cameraKeys: [{"at":0,"position":[…],"target":[…]},…]` move the camera, at seconds
  into the film. `objects: [{"objectId":"…","clip":"fly","path":[[-9,3,0],[9,3,0]],"turn":true}]` play a
  clip, move one object along a path, or both: `closed` joins the path's ends, `turn` points the
  model's front along it, and `modelId` plays the clip on every copy. You get eight frames to judge, and for a loop the
  `seam`: how much of the picture jumps where it starts again, effects included, and why. With `fades`
  its effects or particles don't loop in step and fade into the start instead. Then
  `capture_playground { shot: "Turn", format: "webm" }` saves the file in the pack and says where.
- `manage_playground_scene` makes more scenes, or copies one.

An installed Chrome, Edge or Chromium draws scenes, clips and the release's pictures, without a
window; nobody has to open CatKit. With no browser those calls fail with `renderer_unavailable`
and say what to install; building, reviewing and exporting models that don't move work without one.
A result whose `pictures` says it was drawn without a GPU has true shapes, colours and framing in
a plain light. Don't judge or tune the lighting by it.

## The release

`prepare_release` says what blocks a release, each with what fixes it: models that aren't ready, a
missing license, no showcase scene. Work through it, then check again. It also shows what the ZIP
will hold, so look before you build: the license, which scene is the showcase, and the shape each
model collides as in Godot. Warnings don't block a release.

`prepare_release { godot: true }` loads every finished model in a headless Godot and measures it
there: its size, where it stands, its materials, its collision shape and its clips. Run it before a
release whenever `doctor` finds Godot, instead of writing a test of your own. `godot.failing` names
what came out different, and why.

- `update_pack` sets the license, the showcase scene, and `releaseNotes`, your own text at the top
  of the README. `CC0-1.0`, `CC-BY-4.0` and `CC-BY-SA-4.0` ship with their full text; give the
  whole text of any other license.
- `edit_model { modelId, collision: "none" }` changes a shape that doesn't fit, such as none for a
  decal, or `box`, `convex` or `trimesh`.
- A model used only as scenery doesn't ship: `edit_model { modelId, role: "scene-support" }`.
- `build_release` writes each deliverable as GLB and FBX with a preview, plus its Blend file
  when the selected version has one. A Ready GLB import can ship as it is. The ZIP also
  includes the license and the showcase scene with a picture of it. `wip: true` makes a draft
  of an unfinished pack. An existing ZIP is replaced only with `overwrite: true`.

Each piece in `manifest.json` lists its drawn `triangles`, number of `materials` and
final mesh node names in `parts`. Use those names for lookups in the released GLB.
Even a model with just **one mesh** can ship with a new part name. Compare the
part name with the **lowercase file stem**. If they match,
CatKit adds `_part` to the part so Godot keeps the root name. For example, the model
`Crate` ships as `crate.glb`. Its root is `crate`, so look up its mesh named `crate`
as `crate_part` (or `crate_part2` if taken). The saved revision keeps the original name.

## Files

- `export_models` writes models as GLB, Blend, FBX or VOX to a folder. `Market stall` becomes
  `market-stall.glb`: lower case with hyphens, the same names the release has. Only Latin letters
  and digits stay, so a name in another script exports as `model.glb`, and the release check flags
  it: planning returns that name as `exportsAs`. Give the model a Latin name, or export it alone to
  a file you name in `to`.
- An FBX carries shapes, names, clips and each material's colour, transparency, glow and normal map.
  It has no place for roughness and metal maps, and `leftOut` names the materials that had them.
  Use the GLB where you can.
- `import_models` brings in GLB, FBX, VOX and Blend files.
- `backup_pack` saves a whole pack with every version in one file, which can be many times the size
  of a release. `restore_pack` adds it as a new pack next to the ones there are.

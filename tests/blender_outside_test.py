"""Makes models that point at files in and outside their own folder.

Usage: blender --background --factory-startup --python blender_outside_test.py -- FOLDER
Everything goes in FOLDER/shop, except FOLDER/private, which no model there may reach."""

import os
import shutil
import sys

import bpy

folder = sys.argv[sys.argv.index("--") + 1]
shop, private = os.path.join(folder, "shop"), os.path.join(folder, "private")
for place in (os.path.join(shop, "maps"), private):
    os.makedirs(place)


def picture(path, color):
    made = bpy.data.images.new("made", 8, 8)
    made.pixels[:] = list(color) * 64
    made.filepath_raw, made.file_format = path, "PNG"
    made.save()
    bpy.data.images.remove(made)


def box(name, path):
    """A cube whose colour is the picture at a path, which needn't exist."""
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    nodes = material.node_tree.nodes
    texture = nodes.new("ShaderNodeTexImage")
    texture.image = bpy.data.images.new(name, 8, 8)
    texture.image.source = "FILE"
    texture.image.filepath = path
    material.node_tree.links.new(texture.outputs["Color"], nodes["Principled BSDF"].inputs["Base Color"])
    bpy.ops.mesh.primitive_cube_add(size=1)
    bpy.context.object.name = name
    bpy.context.object.data.materials.append(material)
    return bpy.context.object


def empty():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def blend(name):
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(shop, name), check_existing=False, relative_remap=False)


def fbx(name, mode):
    bpy.ops.export_scene.fbx(filepath=os.path.join(shop, name), path_mode=mode)


empty()
picture(os.path.join(private, "secret.png"), (1, 0, 0, 1))
picture(os.path.join(shop, "beside.png"), (0, 1, 0, 1))
picture(os.path.join(shop, "maps", "below.png"), (0, 0, 1, 1))
secret = os.path.join(private, "secret.png")

box("Secret", secret)
fbx("absolute.fbx", "ABSOLUTE")
fbx("relative.fbx", "RELATIVE")
blend("absolute.blend")
bpy.data.images["Secret"].filepath = "//../private/secret.png"
blend("relative.blend")

empty()
box("Beside", os.path.join(shop, "beside.png"))
box("Below", os.path.join(shop, "maps", "below.png"))
fbx("beside.fbx", "RELATIVE")
# Other places that name a folder: what is rendered, a light's profile, a script and a font.
bpy.context.scene.render.filepath = os.path.join(shop, "renders", "frame")
lamp = bpy.data.lights.new("Lamp", "POINT")
lamp.use_nodes = True
lamp.node_tree.nodes.new("ShaderNodeTexIES").filepath = os.path.join(shop, "lamp.ies")
bpy.context.collection.objects.link(bpy.data.objects.new("Lamp", lamp))
bpy.context.object["notes"] = bpy.data.texts.new("notes.py")
bpy.data.texts["notes.py"].filepath = os.path.join(shop, "scripts", "notes.py")
fonts = os.path.join(bpy.utils.system_resource("DATAFILES"), "fonts")
font = next(name for name in sorted(os.listdir(fonts)) if name.endswith((".ttf", ".woff2")))
shutil.copyfile(os.path.join(fonts, font), os.path.join(shop, font))
sign = bpy.data.curves.new("Sign", "FONT")
sign.font = bpy.data.fonts.load(os.path.join(shop, font))
bpy.context.collection.objects.link(bpy.data.objects.new("Sign", sign))
blend("beside.blend")

# Models that link a whole library, from outside and from beside.
empty()
box("Linked", secret)
for place in (private, shop):
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(place, "library.blend"), check_existing=False)
for place, name in ((private, "outside-library.blend"), (shop, "library-beside.blend")):
    empty()
    with bpy.data.libraries.load(os.path.join(place, "library.blend"), link=True) as (_, target):
        target.objects = ["Linked"]
    bpy.context.scene.collection.objects.link(target.objects[0])
    blend(name)

# Shapes read from a file by a modifier.
empty()
item = box("Cached", "")
item.modifiers.new("Cache", "MESH_CACHE").filepath = os.path.join(private, "shape.mdd")
blend("cache.blend")
if hasattr(bpy.types, "GeometryNodeImportSTL"):
    empty()
    item = box("Nodes", "")
    group = bpy.data.node_groups.new("Reads a file", "GeometryNodeTree")
    group.nodes.new("GeometryNodeImportSTL")
    item.modifiers.new("Nodes", "NODES").node_group = group
    blend("nodes.blend")
